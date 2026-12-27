// Захват экрана для трансляции: DXGI Desktop Duplication → уменьшение на видеокарте → общая текстура.
// Chromium тратит на кадр 3440×1440 около 20 мс (потолок ~51 к/с), сама Windows отдаёт его за 2,5 мс.
// Кадр не покидает видеопамять: текстуру по NT HANDLE забирает Electron (sharedTexture) и отдаёт окну как VideoFrame.
//
// JS:
//   outputs() → [{ index, name, left, top, right, bottom }]  — мониторы в физических пикселях
//   start({ output, width, height, fps }, onFrame(slot, handle, timestampUs)) → { release(slot), stop() }
//   onFrame() без аргументов означает, что источник потерян.
//   Кадр кладётся в одну из SLOTS текстур; пока окно её не вернуло (release), слот не переписываем.

#include <napi.h>
#include <windows.h>
#include <d3d11_1.h>
#include <d2d1.h>
#include <dxgi1_2.h>
#include <wrl/client.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace {

constexpr int SLOTS = 4;

struct Output {
  ComPtr<IDXGIAdapter1> adapter;
  ComPtr<IDXGIOutput1> output;
  DXGI_OUTPUT_DESC desc;
};

std::vector<Output> ListOutputs() {
  std::vector<Output> out;
  ComPtr<IDXGIFactory1> factory;
  if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return out;
  ComPtr<IDXGIAdapter1> adapter;
  for (UINT a = 0;; a++) {
    const HRESULT adapterHr = factory->EnumAdapters1(a, &adapter);
    if (adapterHr == DXGI_ERROR_NOT_FOUND || FAILED(adapterHr)) break;
    ComPtr<IDXGIOutput> o;
    for (UINT i = 0;; i++) {
      const HRESULT outputHr = adapter->EnumOutputs(i, &o);
      if (outputHr == DXGI_ERROR_NOT_FOUND || FAILED(outputHr)) break;
      Output item;
      item.adapter = adapter;
      if (SUCCEEDED(o.As(&item.output)) && SUCCEEDED(o->GetDesc(&item.desc)) && item.desc.AttachedToDesktop) out.push_back(item);
    }
  }
  return out;
}

std::string Utf8(const wchar_t* w) {
  if (!w) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  if (n <= 1) return {};
  // -1 asks Win32 to include the trailing NUL in the required size.
  // Allocate that byte too, then drop it from the returned UTF-8 string.
  std::string s(static_cast<size_t>(n), '\0');
  const int written = WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
  if (written <= 1) return {};
  s.resize(static_cast<size_t>(written - 1));
  return s;
}

Napi::Value Outputs(const Napi::CallbackInfo& info) {
  auto env = info.Env();
  auto list = ListOutputs();
  auto arr = Napi::Array::New(env, list.size());
  for (size_t i = 0; i < list.size(); i++) {
    auto o = Napi::Object::New(env);
    const auto& r = list[i].desc.DesktopCoordinates;
    o.Set("index", (double)i);
    o.Set("name", Utf8(list[i].desc.DeviceName));
    o.Set("left", (double)r.left);
    o.Set("top", (double)r.top);
    o.Set("right", (double)r.right);
    o.Set("bottom", (double)r.bottom);
    arr.Set((uint32_t)i, o);
  }
  return arr;
}

struct FrameMsg {
  int slot;
  double timestampUs;
};

class Capture : public Napi::ObjectWrap<Capture> {
 public:
  static Napi::Function Init(Napi::Env env) {
    return DefineClass(env, "Capture", {InstanceMethod("release", &Capture::Release), InstanceMethod("stop", &Capture::Stop)});
  }

  Capture(const Napi::CallbackInfo& info) : Napi::ObjectWrap<Capture>(info) {
    auto env = info.Env();
    if (info.Length() < 2 || !info[0].IsObject() || !info[1].IsFunction()) {
      Napi::TypeError::New(env, "Неверные параметры захвата экрана").ThrowAsJavaScriptException();
      return;
    }
    auto opts = info[0].As<Napi::Object>();
    auto output = opts.Get("output"), width = opts.Get("width"), height = opts.Get("height"), fps = opts.Get("fps");
    if (!output.IsNumber() || !width.IsNumber() || !height.IsNumber() || !fps.IsNumber()) {
      Napi::TypeError::New(env, "Номер монитора, размер и частота должны быть числами").ThrowAsJavaScriptException();
      return;
    }
    const double outputValue = output.As<Napi::Number>().DoubleValue();
    const double widthValue = width.As<Napi::Number>().DoubleValue();
    const double heightValue = height.As<Napi::Number>().DoubleValue();
    const double fpsValue = fps.As<Napi::Number>().DoubleValue();
    if (!std::isfinite(outputValue) || !std::isfinite(widthValue) || !std::isfinite(heightValue) || !std::isfinite(fpsValue) ||
        std::floor(outputValue) != outputValue || std::floor(widthValue) != widthValue ||
        std::floor(heightValue) != heightValue || std::floor(fpsValue) != fpsValue ||
        outputValue < 0 || outputValue > 255 || widthValue < 2 || widthValue > 3840 ||
        heightValue < 2 || heightValue > 2160 || fpsValue < 1 || fpsValue > 120) {
      Napi::RangeError::New(env, "Размер или частота захвата вне допустимого диапазона").ThrowAsJavaScriptException();
      return;
    }
    outputIndex_ = static_cast<int>(outputValue);
    width_ = static_cast<int>(widthValue);
    height_ = static_cast<int>(heightValue);
    fps_ = static_cast<int>(fpsValue);
    auto name = opts.Get("name");
    std::string err = Setup(name.IsString() ? name.As<Napi::String>().Utf8Value() : "");
    if (!err.empty()) {
      Napi::Error::New(env, err).ThrowAsJavaScriptException();
      return;
    }
    // Ручки текстур отдаём сразу: JS импортирует их один раз на слот
    tsfn_ = Napi::ThreadSafeFunction::New(env, info[1].As<Napi::Function>(), "sozvon-capture", 0, 1);
    tsfnCreated_ = true;
    for (int i = 0; i < SLOTS; i++) free_[i] = true;
    running_ = true;
    // Exceptions must not escape a std::thread entry point (that would terminate Electron).
    // The JS first-frame watchdog will switch to Chromium capture if the worker exits early.
    thread_ = std::thread([this] {
      try {
        Loop();
      } catch (...) {
        // Report worker failures through the same terminal callback as DXGI errors.
      }
      if (running_.exchange(false)) tsfn_.NonBlockingCall();
    });
  }

  ~Capture() { Shutdown(); }

  Napi::Value HandleOf(Napi::Env env, int slot) {
    return Napi::Buffer<uint8_t>::Copy(env, reinterpret_cast<uint8_t*>(&handles_[slot]), sizeof(HANDLE));
  }

 private:
  std::string Setup(const std::string& expectedName) {
    auto outputs = ListOutputs();
    if (outputIndex_ < 0 || outputIndex_ >= (int)outputs.size()) return "Нет такого монитора";
    auto& o = outputs[outputIndex_];
    if (!expectedName.empty() && Utf8(o.desc.DeviceName) != expectedName) return "Изменился список мониторов";
    const auto& r = o.desc.DesktopCoordinates;
    srcW_ = r.right - r.left;
    srcH_ = r.bottom - r.top;
    D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0};
    if (FAILED(D3D11CreateDevice(o.adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr, D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                                 levels, 2, D3D11_SDK_VERSION, &device_, nullptr, &context_)))
      return "Не создать устройство Direct3D";
    output_ = o.output;
    if (FAILED(output_->DuplicateOutput(device_.Get(), &dup_))) return "Windows не даёт захватить этот монитор";

    // Кадр монитора копируем в свою текстуру — её понимает видеопроцессор
    D3D11_TEXTURE2D_DESC d = {};
    d.Width = srcW_;
    d.Height = srcH_;
    d.MipLevels = 1;
    d.ArraySize = 1;
    d.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    d.SampleDesc.Count = 1;
    d.Usage = D3D11_USAGE_DEFAULT;
    d.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    if (FAILED(device_->CreateTexture2D(&d, nullptr, &staging_)) || FAILED(device_->CreateTexture2D(&d, nullptr, &desk_)))
      return "Не создать текстуру кадра";
    // Курсор рисуем Direct2D прямо на кадре в видеопамяти
    ComPtr<IDXGISurface> surface;
    staging_.As(&surface);
    if (FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, d2d_.GetAddressOf())) ||
        FAILED(d2d_->CreateDxgiSurfaceRenderTarget(surface.Get(), D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED)), &target_)))
      return "Не подготовить рисование курсора";

    // Слоты на выход: уменьшенный кадр BGRA, общий по NT HANDLE
    d.Width = width_;
    d.Height = height_;
    d.MiscFlags = D3D11_RESOURCE_MISC_SHARED | D3D11_RESOURCE_MISC_SHARED_NTHANDLE;
    for (int i = 0; i < SLOTS; i++) {
      if (FAILED(device_->CreateTexture2D(&d, nullptr, &slots_[i]))) return "Не создать общую текстуру";
      ComPtr<IDXGIResource1> res;
      slots_[i].As(&res);
      if (FAILED(res->CreateSharedHandle(nullptr, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, nullptr, &handles_[i])))
        return "Не создать ручку общей текстуры";
    }

    // Видеопроцессор уменьшает кадр на видеокарте
    if (FAILED(device_.As(&vdev_)) || FAILED(context_.As(&vctx_))) return "Нет видеопроцессора";
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC cd = {};
    cd.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    cd.InputWidth = srcW_;
    cd.InputHeight = srcH_;
    cd.OutputWidth = width_;
    cd.OutputHeight = height_;
    cd.InputFrameRate = {(UINT)fps_, 1};
    cd.OutputFrameRate = {(UINT)fps_, 1};
    cd.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
    if (FAILED(vdev_->CreateVideoProcessorEnumerator(&cd, &venum_)) || FAILED(vdev_->CreateVideoProcessor(venum_.Get(), 0, &vproc_)))
      return "Не создать видеопроцессор";
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC iv = {};
    iv.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    if (FAILED(vdev_->CreateVideoProcessorInputView(staging_.Get(), venum_.Get(), &iv, &inView_))) return "Видеопроцессор не принимает кадр";
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ov = {};
    ov.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    for (int i = 0; i < SLOTS; i++)
      if (FAILED(vdev_->CreateVideoProcessorOutputView(slots_[i].Get(), venum_.Get(), &ov, &outView_[i]))) return "Видеопроцессор не пишет в текстуру";
    RECT src = {0, 0, srcW_, srcH_};
    vctx_->VideoProcessorSetStreamSourceRect(vproc_.Get(), 0, TRUE, &src);
    vctx_->VideoProcessorSetStreamAutoProcessingMode(vproc_.Get(), 0, FALSE);
    D3D11_QUERY_DESC qd = {D3D11_QUERY_EVENT, 0};
    if (FAILED(device_->CreateQuery(&qd, &done_))) return "Не создать запрос завершения кадра";
    return "";
  }

  // Каждое изменение экрана сразу копируем в desk_ (иначе пропущенный между отправками кадр потерялся бы),
  // а наружу шлём не чаще fps: монитор 144 Гц, трансляция 60. Сдвинулся только курсор — тоже новый кадр
  void Loop() {
    using clock = std::chrono::steady_clock;
    const auto interval = std::chrono::microseconds(1000000 / fps_);
    auto next = clock::now();
    bool dirty = false, haveFrame = false;
    auto lostAt = clock::time_point{};
    while (running_) {
      if (lostAt != clock::time_point{} && clock::now() - lostAt > std::chrono::seconds(3)) break;
      if (!dup_) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
        if (!running_) break;
        if (FAILED(output_->DuplicateOutput(device_.Get(), &dup_)) || !dup_) continue;
      }
      auto wait = std::chrono::duration_cast<std::chrono::milliseconds>(next - clock::now()).count();
      DXGI_OUTDUPL_FRAME_INFO fi;
      ComPtr<IDXGIResource> res;
      HRESULT hr = dup_->AcquireNextFrame(dirty ? (UINT)std::clamp<long long>(wait, 1, 100) : 100, &fi, &res);
      if (hr == DXGI_ERROR_ACCESS_LOST) {
        // Allow a short mode switch, but never keep streaming stale frames forever.
        if (lostAt == clock::time_point{}) lostAt = clock::now();
        dup_.Reset();
        dirty = haveFrame = pointerVisible_ = false;
        continue;
      }
      if (FAILED(hr) && hr != DXGI_ERROR_WAIT_TIMEOUT) break;
      if (SUCCEEDED(hr)) {
        if (fi.LastPresentTime.QuadPart != 0) {
          ComPtr<ID3D11Texture2D> frame;
          D3D11_TEXTURE2D_DESC desc{};
          if (res && SUCCEEDED(res.As(&frame)) && frame) frame->GetDesc(&desc);
          if (!frame || desc.Width != static_cast<UINT>(srcW_) || desc.Height != static_cast<UINT>(srcH_)) {
            dup_->ReleaseFrame();
            break;
          }
          context_->CopyResource(desk_.Get(), frame.Get());
          haveFrame = true;
          lostAt = clock::time_point{};
          dirty = true;
        }
        if (fi.LastMouseUpdateTime.QuadPart != 0) {
          UpdatePointer(fi);
          dirty = true;
        }
        dup_->ReleaseFrame();
      }
      auto now = clock::now();
      if (!haveFrame || !dirty || now < next) continue;
      int slot = TakeSlot();
      if (slot < 0) continue;  // окно не успевает забирать — отправим, когда освободится слот
      dirty = false;
      next = std::max(next + interval, now);
      if (!Compose(slot)) break;
      auto msg = new FrameMsg{slot, (double)std::chrono::duration_cast<std::chrono::microseconds>(now.time_since_epoch()).count()};
      if (tsfn_.BlockingCall(msg, [this](Napi::Env env, Napi::Function cb, FrameMsg* m) {
            // Кадр ждал в очереди, а захват уже остановили: ручки текстур закрыты — не отдаём
            if (!running_) return delete m;
            cb.Call({Napi::Number::New(env, m->slot), HandleOf(env, m->slot), Napi::Number::New(env, m->timestampUs)});
            delete m;
          }) != napi_ok)
        delete msg;
    }
  }

  // Кадр для отправки: экран + курсор → уменьшение видеопроцессором в слот; ждём, пока видеокарта закончит
  bool Compose(int slot) {
    context_->CopyResource(staging_.Get(), desk_.Get());
    if (pointerVisible_ && cursor_) {
      target_->BeginDraw();
      auto size = cursor_->GetSize();
      target_->DrawBitmap(cursor_.Get(), D2D1::RectF((float)pointerX_, (float)pointerY_, pointerX_ + size.width, pointerY_ + size.height));
      target_->EndDraw();
    }
    D3D11_VIDEO_PROCESSOR_STREAM stream = {};
    stream.Enable = TRUE;
    stream.pInputSurface = inView_.Get();
    if (FAILED(vctx_->VideoProcessorBlt(vproc_.Get(), outView_[slot].Get(), 0, 1, &stream))) return false;
    context_->End(done_.Get());
    context_->Flush();
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (running_) {
      HRESULT hr = context_->GetData(done_.Get(), nullptr, 0, 0);
      if (hr != S_FALSE) return hr == S_OK;
      if (std::chrono::steady_clock::now() >= deadline) break;
      std::this_thread::yield();
    }
    return false;
  }

  // Курсор: Desktop Duplication отдаёт его отдельно — где он и (при смене) как выглядит
  void UpdatePointer(const DXGI_OUTDUPL_FRAME_INFO& fi) {
    pointerVisible_ = fi.PointerPosition.Visible;
    pointerX_ = fi.PointerPosition.Position.x;
    pointerY_ = fi.PointerPosition.Position.y;
    if (!fi.PointerShapeBufferSize) return;
    // Не выделяем и не читаем бесконечный/некорректный буфер, если драйвер вернул мусорные метаданные.
    constexpr UINT kMaxPointerShapeBytes = 16 * 1024 * 1024;
    if (fi.PointerShapeBufferSize > kMaxPointerShapeBytes) return;
    std::vector<uint8_t> buf(fi.PointerShapeBufferSize);
    UINT used = 0;
    DXGI_OUTDUPL_POINTER_SHAPE_INFO si = {};
    if (FAILED(dup_->GetFramePointerShape((UINT)buf.size(), buf.data(), &used, &si))) return;
    if (used > buf.size() || !si.Width || !si.Height || !si.Pitch ||
        (si.Type != DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME &&
         si.Type != DXGI_OUTDUPL_POINTER_SHAPE_TYPE_COLOR &&
         si.Type != DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR)) return;
    buf.resize(used);
    cursor_ = CursorBitmap(buf, si);
  }

  // Форма курсора → картинка BGRA с прозрачностью (premultiplied) для Direct2D.
  // Инверсию цвета под курсором (I-образный курсор текста) заменяем чёрным — на трансляции её не повторить
  ComPtr<ID2D1Bitmap> CursorBitmap(const std::vector<uint8_t>& buf, const DXGI_OUTDUPL_POINTER_SHAPE_INFO& si) {
    const bool mono = si.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME;
    if (mono && (si.Height < 2 || (si.Height & 1))) return nullptr;
    const UINT w = si.Width, h = mono ? si.Height / 2 : si.Height;
    if (w > 4096 || h > 4096) return nullptr;
    const UINT bytesPerRow = mono ? ((w + 7) / 8) : w * 4;
    if (si.Pitch < bytesPerRow ||
        static_cast<size_t>(si.Pitch) * si.Height > buf.size() ||
        static_cast<size_t>(w) * h > 16 * 1024 * 1024 / sizeof(uint32_t)) return nullptr;
    std::vector<uint32_t> px(static_cast<size_t>(w) * h);
    for (UINT y = 0; y < h; y++)
      for (UINT x = 0; x < w; x++) {
        uint32_t out = 0;
        if (mono) {
          const uint8_t bit = 0x80 >> (x % 8);
          const bool andBit = buf[y * si.Pitch + x / 8] & bit, xorBit = buf[(y + h) * si.Pitch + x / 8] & bit;
          if (!andBit) out = xorBit ? 0xFFFFFFFF : 0xFF000000;
          else if (xorBit) out = 0xFF000000;
        } else {
          uint32_t c;
          std::memcpy(&c, &buf[static_cast<size_t>(y) * si.Pitch + static_cast<size_t>(x) * 4], sizeof(c));
          if (si.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR) {
            const bool xorMask = (c >> 24) == 0xFF;
            out = xorMask ? ((c & 0xFFFFFF) ? 0xFF000000 : 0) : (c | 0xFF000000);
          } else {
            const uint32_t a = c >> 24;
            out = (a << 24) | ((((c >> 16) & 0xFF) * a / 255) << 16) | ((((c >> 8) & 0xFF) * a / 255) << 8) | ((c & 0xFF) * a / 255);
          }
        }
        px[y * w + x] = out;
      }
    ComPtr<ID2D1Bitmap> bmp;
    D2D1_BITMAP_PROPERTIES props = D2D1::BitmapProperties(D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED));
    if (FAILED(target_->CreateBitmap(D2D1::SizeU(w, h), px.data(), w * 4, props, &bmp))) return nullptr;
    return bmp;
  }

  int TakeSlot() {
    std::lock_guard<std::mutex> lock(mu_);
    for (int i = 0; i < SLOTS; i++)
      if (free_[i]) {
        free_[i] = false;
        return i;
      }
    return -1;  // окно не успевает забирать — кадр пропускаем
  }

  Napi::Value Release(const Napi::CallbackInfo& info) {
    if (info.Length() < 1 || !info[0].IsNumber()) {
      Napi::TypeError::New(info.Env(), "Номер слота должен быть числом").ThrowAsJavaScriptException();
      return info.Env().Undefined();
    }
    int slot = info[0].As<Napi::Number>().Int32Value();
    std::lock_guard<std::mutex> lock(mu_);
    if (slot >= 0 && slot < SLOTS) free_[slot] = true;
    return info.Env().Undefined();
  }

  Napi::Value Stop(const Napi::CallbackInfo& info) {
    Shutdown();
    return info.Env().Undefined();
  }

  void Shutdown() {
    if (shutdown_.exchange(true)) return;
    running_ = false;
    if (thread_.joinable()) thread_.join();
    if (tsfnCreated_) {
      tsfn_.Release();
      tsfnCreated_ = false;
    }
    for (auto& h : handles_)
      if (h) CloseHandle(h), h = nullptr;
    // Захват монитора отпускаем сразу, а не при сборке мусора: Windows не даёт второй захват того же
    // монитора, пока жив первый, — иначе повторный показ (смена окна на ходу) уходил бы в Chromium
    dup_.Reset();
    output_.Reset();
  }

  int outputIndex_ = 0, width_ = 0, height_ = 0, fps_ = 60, srcW_ = 0, srcH_ = 0;
  ComPtr<ID3D11Device> device_;
  ComPtr<ID3D11DeviceContext> context_;
  ComPtr<IDXGIOutput1> output_;
  ComPtr<IDXGIOutputDuplication> dup_;
  ComPtr<ID3D11Texture2D> staging_;
  ComPtr<ID3D11Texture2D> desk_;  // последний кадр экрана без курсора
  ComPtr<ID2D1Factory> d2d_;
  ComPtr<ID2D1RenderTarget> target_;
  ComPtr<ID2D1Bitmap> cursor_;
  bool pointerVisible_ = false;
  int pointerX_ = 0, pointerY_ = 0;
  ComPtr<ID3D11Texture2D> slots_[SLOTS];
  HANDLE handles_[SLOTS] = {};
  ComPtr<ID3D11VideoDevice> vdev_;
  ComPtr<ID3D11VideoContext> vctx_;
  ComPtr<ID3D11VideoProcessorEnumerator> venum_;
  ComPtr<ID3D11VideoProcessor> vproc_;
  ComPtr<ID3D11VideoProcessorInputView> inView_;
  ComPtr<ID3D11VideoProcessorOutputView> outView_[SLOTS];
  ComPtr<ID3D11Query> done_;
  Napi::ThreadSafeFunction tsfn_;
  bool tsfnCreated_ = false;
  std::thread thread_;
  std::atomic<bool> running_{false};
  std::atomic<bool> shutdown_{false};
  std::mutex mu_;
  bool free_[SLOTS] = {};
};

// Приоритет процесса Созвона на время трансляции: тяжёлая игра занимает процессор, и кодировщик (окно
// приложения) с передачей кадров (процесс видеокарты) не успевают — 1440p падал до 17 к/с. «Выше обычного»
// ставится без прав администратора. setPriority(pid, 'above' | 'normal') → true, если получилось
Napi::Value SetPriority(const Napi::CallbackInfo& info) {
  if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsString()) {
    Napi::TypeError::New(info.Env(), "Ожидаются PID процесса и уровень приоритета").ThrowAsJavaScriptException();
    return info.Env().Undefined();
  }
  const DWORD pid = info[0].As<Napi::Number>().Uint32Value();
  const std::string level = info[1].As<Napi::String>().Utf8Value();
  if (!pid || (level != "above" && level != "normal")) return Napi::Boolean::New(info.Env(), false);
  HANDLE process = OpenProcess(PROCESS_SET_INFORMATION, FALSE, pid);
  if (!process) return Napi::Boolean::New(info.Env(), false);
  const BOOL ok = SetPriorityClass(process, level == "above" ? ABOVE_NORMAL_PRIORITY_CLASS : NORMAL_PRIORITY_CLASS);
  CloseHandle(process);
  return Napi::Boolean::New(info.Env(), ok != FALSE);
}

Napi::FunctionReference* captureCtor = nullptr;

Napi::Value Start(const Napi::CallbackInfo& info) {
  return captureCtor->New({info[0], info[1]});
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  captureCtor = new Napi::FunctionReference(Napi::Persistent(Capture::Init(env)));
  exports.Set("outputs", Napi::Function::New(env, Outputs));
  exports.Set("start", Napi::Function::New(env, Start));
  exports.Set("setPriority", Napi::Function::New(env, SetPriority));
  return exports;
}

}  // namespace

NODE_API_MODULE(sozvon_capture, Init)
