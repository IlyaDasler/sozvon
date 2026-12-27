// Кадрирование аватаров, обложек и рисунков набора.
let cropView = null;
let cropBitmap = null;
let cropDone = null;

function drawCrop() {
  const { x, y, width, height, side } = cropRect(cropView);
  const stage = $('crop-stage');
  const ctx = $('crop-stage').getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, stage.width, stage.height);
  ctx.drawImage(cropBitmap, x, y, width ?? side, height ?? side, 0, 0, stage.width, stage.height);
  $('crop-zoom').value = cropView.zoom;
}

function askCrop(bitmap, { title, round, aspect = 1 }) {
  closeCrop(null);
  cropBitmap = bitmap;
  cropView = startCrop(bitmap.width, bitmap.height, aspect);
  const stage = $('crop-stage');
  stage.width = aspect === 1 ? 600 : 960;
  stage.height = Math.round(stage.width / aspect);
  $('crop-box').style.aspectRatio = String(aspect);
  $('crop').classList.toggle('wide-crop', aspect > 1);
  $('crop-title').textContent = title;
  $('crop-box').classList.toggle('round', round);
  $('crop-zoom').max = CROP_MAX_ZOOM;
  $('crop').classList.remove('hidden');
  drawCrop();
  $('crop-zoom').focus();
  return new Promise((resolve) => (cropDone = resolve));
}

function closeCrop(result) {
  if (!cropDone) return;
  const done = cropDone;
  cropDone = null;
  cropBitmap = cropView = null;
  $('crop').classList.add('hidden');
  done(result);
}

function moveCrop(view) {
  cropView = view;
  drawCrop();
}

const cropOpen = () => Boolean(cropDone);

$('crop-stage').onkeydown = event => {
  const step = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[event.key];
  if (!step || !cropView) return;
  event.preventDefault();
  moveCrop(panCrop(cropView, ...step, event.currentTarget.clientWidth));
};
$('crop-ok').onclick = () => closeCrop(cropRect(cropView));
$('crop-cancel').onclick = () => closeCrop(null);
$('crop').onclick = (e) => e.target === $('crop') && closeCrop(null);
$('crop-zoom').oninput = (e) => moveCrop(zoomCrop(cropView, Number(e.target.value)));
$('crop-stage').addEventListener('wheel', (e) => {
  e.preventDefault();
  moveCrop(zoomCrop(cropView, cropView.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
}, { passive: false });
$('crop-stage').addEventListener('pointerdown', (e) => {
  const stage = e.currentTarget;
  let { clientX: lastX, clientY: lastY } = e;
  stage.setPointerCapture?.(e.pointerId);
  const move = (m) => {
    if (!cropView) return up();
    moveCrop(panCrop(cropView, m.clientX - lastX, m.clientY - lastY, stage.clientWidth));
    lastX = m.clientX;
    lastY = m.clientY;
  };
  const up = () => {
    stage.removeEventListener('pointermove', move);
    stage.removeEventListener('pointerup', up);
    stage.removeEventListener('pointercancel', up);
  };
  stage.addEventListener('pointermove', move);
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
});
