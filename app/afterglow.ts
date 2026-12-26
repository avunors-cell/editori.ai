// A deterministic, full-resolution still. The sample follows the regular upload path.
export function paint(canvas: HTMLCanvasElement) {
  const w = 1920,
    h = 1080;
  if (canvas.dataset.ready) return;
  canvas.width = w;
  canvas.height = h;
  canvas.dataset.ready = "true";
  const c = canvas.getContext("2d")!;
  let seed = 3624;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const sky = c.createLinearGradient(0, 0, 0, 850);
  sky.addColorStop(0, "#373365");
  sky.addColorStop(0.32, "#b46585");
  sky.addColorStop(0.6, "#ff955b");
  sky.addColorStop(0.84, "#ffcd80");
  sky.addColorStop(1, "#fedfa2");
  c.fillStyle = sky;
  c.fillRect(0, 0, w, h);
  for (let i = 0; i < 160; i++) {
    c.fillStyle = "rgba(255,249,220," + random() * 0.85 + ")";
    c.fillRect(random() * w, random() * 300, random() * 3, 2);
  }
  const sun = 1395;
  const glow = c.createRadialGradient(sun, 455, 170, sun, 455, 600);
  glow.addColorStop(0, "#ffba50b0");
  glow.addColorStop(1, "#ff8c3800");
  c.fillStyle = glow;
  c.fillRect(0, 0, w, 900);
  c.fillStyle = "#fff4bd";
  c.beginPath();
  c.arc(sun, 455, 205, 0, Math.PI * 2);
  c.fill();
  for (let i = 0; i < 80; i++) {
    const x = random() * w,
      y = random() * 340 + 260;
    c.fillStyle = random() > 0.4 ? "#ffcd8724" : "#ee82712e";
    c.fillRect(x, y, random() * 350, random() * 5);
  }
  const lake = c.createLinearGradient(0, 770, 0, h);
  lake.addColorStop(0, "#f5a272");
  lake.addColorStop(1, "#624873");
  c.fillStyle = lake;
  c.fillRect(0, 768, w, h);
  for (let i = 0; i < 3300; i++) {
    const x = random() * w,
      y = random() * 320 + 766;
    c.fillStyle =
      Math.abs(x - sun) < random() * 210
        ? "#ffdb857d"
        : random() < 0.5
          ? "#ffb5783b"
          : "#713c6336";
    c.fillRect(x, y, random() * 45 + 1, random() * 3);
  }
  function ridge(points: number[], color: string, end: number, trees = 0) {
    let rough = 0;
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, end);
    const samples = [];
    for (let x = 0; x < w; x++) {
      const n = (x / w) * (points.length - 1),
        k = Math.floor(n);
      rough = (rough + (random() - 0.5) * 6) * 0.95;
      const y =
        points[k] +
        (n - k) * (points[k + 1] - points[k]) +
        Math.sin(x * 0.027) * 7 +
        Math.cos(x * 0.093) * 3 +
        rough;
      samples.push(y);
      c.lineTo(x, Math.min(end, y));
    }
    c.lineTo(w, end);
    c.closePath();
    c.fill();
    if (!trees) return;
    for (let x = 0; x < w; x += 3) {
      const y = samples[x] + 6,
        size = (0.15 + random() ** 3) * trees;
      if (y > end) continue;
      for (let i = 0; i < 5; i++) {
        const dx = size * (i + 1) * 0.028,
          base = y - size * 0.65 + size * i * 0.17;
        c.beginPath();
        c.moveTo(x, base - size * 0.39);
        c.lineTo(x - dx, base);
        c.lineTo(x + dx, base);
        c.fill();
      }
    }
  }
  ridge(
    [
      580, 595, 525, 560, 632, 550, 570, 498, 596, 565, 635, 586, 649, 588, 613,
      501, 532, 390, 454,
    ],
    "#c96e67",
    769,
  );
  ridge(
    [
      400, 484, 546, 462, 525, 480, 570, 593, 618, 670, 646, 702, 637, 656, 580,
      602, 494,
    ],
    "#934966",
    781,
  );
  ridge(
    [
      320, 423, 400, 558, 603, 590, 675, 680, 727, 716, 760, 790, 714, 703, 655,
      540, 454,
    ],
    "#593660",
    802,
    22,
  );
  ridge(
    [
      415, 500, 604, 551, 650, 700, 760, 785, 860, 872, 915, 939, 955, 880, 820,
      746, 705,
    ],
    "#31264b",
    862,
    50,
  );
  ridge(
    [
      470, 620, 657, 684, 760, 826, 858, 890, 926, 990, 1110, 1200, 1290, 1150,
      1140, 1010, 943, 912, 787,
    ],
    "#15162e",
    1300,
    115,
  );
  for (const [x, y, s] of [
    [1050, 343, 18],
    [1107, 320, 12],
    [1150, 330, 7],
    [991, 391, 10],
  ]) {
    c.strokeStyle = "#402547";
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(x - s, y - 6);
    c.quadraticCurveTo(x - 3, y - 7, x, y);
    c.quadraticCurveTo(x + 4, y - 9, x + s, y - 11);
    c.stroke();
  }
  const data = c.getImageData(0, 0, w, h),
    pixels = data.data;
  for (let i = 0; i < pixels.length; i += 4) {
    const grain = (random() - 0.5) * 16;
    pixels[i] += grain;
    pixels[i + 1] += grain;
    pixels[i + 2] += grain;
  }
  c.putImageData(data, 0, 0);
}
export async function sample() {
  const canvas = document.createElement("canvas");
  paint(canvas);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(Error("Unable to prepare sample."))),
      "image/jpeg",
      0.95,
    ),
  );
  return new File([blob], "Afterglow.jpg", { type: "image/jpeg" });
}
