const width = 720;
const height = 430;
const track = [78, 208, 297, 472, 607];
const ink = '#002550';
const blue = '#0055bc';
const azure = '#0073fe';
const light = '#d6e6ff';
const paper = '#f7faff';
const stroke = '#7496bd';
const signal = '#a8590d';

export function createFactory(canvas, reducedMotion) {
  const ctx = canvas.getContext('2d');
  const project = (x, y, z = 0) => [85 + .84 * x - .64 * y, 133 + .33 * x + .42 * y - z];
  let position = 0;
  let stage = 0;
  let approved = false;
  let gateLift = 0;
  let mark = 'PR';

  function polygon(points, color, outline = stroke) {
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...project(...point));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    if (outline) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function line(from, to, color, thickness = 1) {
    ctx.beginPath();
    ctx.moveTo(...project(...from));
    ctx.lineTo(...project(...to));
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.stroke();
  }

  function block(x, y, z, length, depth, tall, top = paper, front = light, side = '#afc7e6', edge = stroke) {
    const right = x + length;
    const near = y + depth;
    const high = z + tall;
    polygon([[x, near, z], [right, near, z], [right, near, high], [x, near, high]], front, edge);
    polygon([[right, y, z], [right, near, z], [right, near, high], [right, y, high]], side, edge);
    polygon([[x, y, high], [right, y, high], [right, near, high], [x, near, high]], top, edge);
  }

  function led(x, y, z, color, radius = 3) {
    ctx.beginPath();
    ctx.arc(...project(x, y, z), radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function label(x, y, z, value, color = blue, size = 11) {
    ctx.font = '600 ' + size + 'px "JetBrains Mono", monospace';
    ctx.fillStyle = color;
    ctx.fillText(value, ...project(x, y, z));
  }

  function annotation(x, text, active) {
    const color = active ? blue : '#4d6d93';
    line([x, -94, 10], [x, -94, 94], active ? azure : stroke);
    led(x, -94, 10, active ? azure : stroke, 2);
    label(x - 5, -94, 103, text, color);
  }

  function drawGrid() {
    for (let x = -20; x <= 700; x += 20) {
      for (let y = -142; y <= 158; y += 20) {
        const [px, py] = project(x, y);
        ctx.fillStyle = x % 100 === 0 ? '#9ab5d6' : '#c0d1e7';
        ctx.fillRect(px, py, 1.4, 1.4);
      }
    }
    polygon([[8, -100], [664, -100], [664, 104], [8, 104]], '#dae7f7', '#a5bdde');
    block(7, -103, 2, 657, 200, 12, '#eaf2fe', '#bed1e9', '#93afd1');
    for (let x = 18; x <= 655; x += 13) {
      line([x, 84, 15], [x, 92, 15], x % 5 === 0 ? '#6187b4' : '#a5bdde');
      line([x, -101, 15], [x, -92, 15], '#b5c8e1');
    }
    for (const x of [17, 654]) {
      led(x, -92, 15, stroke, 2.3);
      led(x, 89, 15, stroke, 2.3);
    }
  }

  function drawBelt() {
    block(18, -27, 14, 635, 55, 11, '#9bb6d6', '#7795b9', '#6082a9', '#6789b2');
    for (let x = 24; x < 651; x += 10) {
      line([x, -26, 26], [x, 27, 26], '#617fa5');
    }
    line([20, -26, 27], [650, -26, 27], ink, 2);
    line([20, 27, 27], [650, 27, 27], ink, 2);
    const travel = track[0] + (track.at(-1) - track[0]) * position;
    line([track[0], 33, 29], [travel, 33, 29], azure, 2);
    led(travel, 33, 29, azure);
  }

  function drawIntake() {
    block(42, -87, 14, 70, 53, 41, '#f7faff', '#96b6df', '#698fbf');
    block(50, -78, 55, 53, 30, 6, '#d6e6ff', '#a3bee2', '#7fa2cf');
    block(62, -75, 61, 28, 22, 5, 'white', light);
    for (let x = 54; x < 105; x += 8) {
      line([x, -34, 40], [x, -34, 27], '#496f9e', 1.5);
    }
    led(100, -34, 48, stage === 0 ? azure : '#c7d6e8');
  }

  function drawSpec() {
    block(179, -82, 14, 63, 48, 18, '#d6e6ff', '#91b4df', '#759ccd');
    block(186, -71, 32, 48, 13, 61, '#edf4ff', '#a9c5e8', '#729acb');
    block(192, -57, 50, 36, 4, 34, stage === 1 ? '#c1dcff' : '#e9f2ff', ink, '#759ccd');
    for (const z of [60, 66, 72]) {
      line([198, -52, z], [222 - (z % 5), -52, z], '#8ac0ff');
    }
    led(212, -35, 25, azure);
  }

  function drawGate(rear) {
    const waiting = stage === 2 && !approved;
    const frameColor = waiting ? '#f68d2e' : azure;
    const beam = waiting ? '#ffc37e' : '#82b7ff';
    if (rear) {
      block(321, -48, 14, 33, 18, 109, beam, frameColor, blue, blue);
      return;
    }
    block(321, 36, 14, 33, 18, 109, beam, frameColor, blue, blue);
    block(321, -48, 115, 33, 102, 15, '#eef5ff', frameColor, blue, blue);
    const barHeight = 55 + gateLift * 53;
    block(334, -28, barHeight, 8, 64, 5, beam, frameColor, frameColor, waiting ? signal : blue);
    label(329, 56, 120, waiting ? '!' : 'G', waiting ? signal : blue, 13);
    led(337, 55, 98, waiting ? signal : blue, 4);
  }

  function drawVerifier() {
    block(443, -84, 14, 62, 47, 57, '#e4f1ff', '#abc9ec', '#699acb');
    block(452, -77, 71, 44, 31, 7, stage === 3 ? '#c1dcff' : '#f5faff', '#adc7e8');
    for (let x = 450; x < 499; x += 7) {
      line([x, -36, 56], [x, -36, 36], '#4a74a5', 1.5);
    }
    led(475, -36, 64, stage >= 3 ? azure : '#d6e6ff');
    line([475, -36, 61], [475, -8, 29], stage === 3 ? azure : '#8fb3dc', 1.4);
  }

  function drawHandoff() {
    block(574, -81, 14, 69, 46, 30, '#e4f1ff', '#abc9ec', '#769dcc');
    block(587, -76, 44, 45, 30, 13, stage === 4 ? '#c1dcff' : '#f5faff', '#b4cbe8');
    label(594, -44, 46, mark, blue, 11);
    led(630, -34, 32, stage === 4 ? azure : '#c7d6e8');
  }

  function drawSheet() {
    const x = track[0] + (track.at(-1) - track[0]) * position - 19;
    block(x, -15, 27, 40, 30, 6, azure, blue, '#003b82', blue);
    block(x + 4, -12, 33, 31, 24, 2, 'white', light, '#a1c2ee', blue);
    for (const y of [-6, -1, 4]) line([x + 10, y, 36], [x + 27, y, 36], blue);
    if (stage === 4) {
      line([x + 18, 4, 37], [x + 22, 8, 37], azure, 2);
      line([x + 22, 8, 37], [x + 31, -4, 37], azure, 2);
    }
  }

  function draw() {
    if (!ctx) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== width * scale || canvas.height !== height * scale) {
      canvas.width = width * scale;
      canvas.height = height * scale;
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = 'round';
    drawGrid();
    drawBelt();
    drawIntake();
    drawSpec();
    drawGate(true);
    drawVerifier();
    drawHandoff();
    drawSheet();
    drawGate(false);
    track.forEach((x, index) => {
      annotation(index === 2 ? 340 : x, String(index + 1).padStart(2, '0'), index === stage);
    });
    label(-33, 57, 1, 'RIG / 01', '#4d6d93', 10);
  }

  function show(nextStage, { duration = 0, gateOpen = approved, outputMark = mark } = {}) {
    stage = nextStage;
    approved = gateOpen;
    mark = outputMark;
    const target = (track[stage] - track[0]) / (track.at(-1) - track[0]);
    const targetLift = approved ? 1 : 0;
    if (!duration || reducedMotion.matches) {
      position = target;
      gateLift = targetLift;
      draw();
      return Promise.resolve();
    }
    const from = position;
    const initialLift = gateLift;
    const start = performance.now();
    return new Promise((resolve) => {
      function tick(now) {
        const fraction = reducedMotion.matches ? 1 : Math.min((now - start) / duration, 1);
        position = from + (target - from) * fraction * fraction * (3 - 2 * fraction);
        gateLift = initialLift + (targetLift - initialLift) * Math.min(fraction * 3, 1);
        draw();
        if (fraction < 1) {
          requestAnimationFrame(tick);
        } else {
          resolve();
        }
      }
      requestAnimationFrame(tick);
    });
  }

  draw();
  document.fonts.ready.then(draw);
  window.addEventListener('resize', draw);
  return { show };
}
