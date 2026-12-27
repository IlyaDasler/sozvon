// Координаты в пикселях исходного изображения. aspect — ширина рамки / высота.
const CROP_MAX_ZOOM = 4;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Сначала показываем середину картинки целиком по короткой стороне */
const startCrop = (width, height, aspect = 1) => ({ width, height, aspect, zoom: 1, cx: width / 2, cy: height / 2 });

function cropRect({ width, height, zoom, cx, cy, aspect = 1 }) {
  const w = Math.min(width, height * aspect) / zoom;
  const h = w / aspect;
  const x = clamp(cx - w / 2, 0, width - w);
  const y = clamp(cy - h / 2, 0, Math.max(0, height - h));
  return aspect === 1 ? { x, y, side: w } : { x, y, width: w, height: h };
}

function settleCrop(view) {
  const rect = cropRect(view);
  return { ...view, cx: rect.x + (rect.width ?? rect.side) / 2, cy: rect.y + (rect.height ?? rect.side) / 2 };
}

/** Потянули картинку на dx, dy точек окна размером stage: картинка едет за рукой, квадрат — навстречу */
function panCrop(view, dx, dy, stage) {
  const rect = cropRect(view);
  const scale = (rect.width ?? rect.side) / stage;
  return settleCrop({ ...view, cx: view.cx - dx * scale, cy: view.cy - dy * scale });
}

function zoomCrop(view, zoom) {
  return settleCrop({ ...view, zoom: clamp(zoom, 1, CROP_MAX_ZOOM) });
}

if (typeof module !== 'undefined') module.exports = { CROP_MAX_ZOOM, cropRect, panCrop, startCrop, zoomCrop };
