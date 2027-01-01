export function fullFrame(width, height) {
  return [[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]]
}

export function validCorners(points, width, height) {
  // A positive cross product at every vertex keeps the crop convex and ordered.
  return points.every(([x, y], i) => {
    const [u, v] = points[(i + 1) % 4]
    const [s, t] = points[(i + 2) % 4]
    return (u - x) * (t - y) - (v - y) * (s - x) > width * height * 0.008
  })
}

// On a low-resolution preview, look for a large bright sheet surrounded by
// darker background. Leave all four edges intact on ambiguous backgrounds.
export function findPage({ data, width, height }, desk = false) {
  const size = width * height
  const luminance = new Uint8Array(size)
  const histogram = new Uint32Array(256)
  let sum = 0
  for (let i = 0; i < size; i++) {
    const j = i * 4
    const light = (data[j] * 3 + data[j + 1] * 6 + data[j + 2]) / 10 | 0
    luminance[i] = light
    histogram[light]++
    sum += light
  }

  // Otsu threshold separates paper and desk without assuming a fixed exposure.
  let count = 0, dark = 0, best = 0, threshold = 0
  for (let i = 0; i < 255; i++) {
    count += histogram[i]
    dark += histogram[i] * i
    if (!count || count === size) continue
    const gap = (sum - dark) / (size - count) - dark / count
    const score = count * (size - count) * gap * gap
    if (score > best) {
      best = score
      threshold = gap > 30 ? dark / count + gap * 0.5 : 255
    }
  }

  const queue = new Int32Array(size)
  let largest = size * (desk ? 0.035 : 0.15), page = null
  for (let i = 0; i < size; i++) {
    if (luminance[i] <= threshold) continue
    let tail = 0, border = 0
    let points = [null, null, null, null]
    const scores = [-Infinity, -Infinity, -Infinity, -Infinity]
    function enqueue(n) {
      if (luminance[n] > threshold) {
        queue[tail++] = n
        luminance[n] = 0
      }
    }
    enqueue(i)
    for (let k = 0; k < tail; k++) {
      const n = queue[k], x = n % width, y = Math.floor(n / width)
      if (!x || !y || x === width - 1 || y === height - 1) border++
      if (x) enqueue(n - 1)
      if (x < width - 1) enqueue(n + 1)
      if (y) enqueue(n - width)
      if (y < height - 1) enqueue(n + width)
      if (desk) continue
      const values = [-x - y, x - y, x + y, y - x]
      for (let v = 0; v < 4; v++) {
        if (values[v] > scores[v]) {
          scores[v] = values[v]
          points[v] = [x, y]
        }
      }
    }
    if (tail < largest || border > (desk ? 0 : (width + height) * 0.12)) continue
    if (desk) {
      points = sheetHull(queue.subarray(0, tail), width, height)
      if (!points || points.reduce((sum, p) => sum + p[1], 0) < height * 1.65) continue
    }
    if (!validCorners(points, width, height)) continue
    const area = points.reduce((total, [x, y], v) => {
      const [u, w] = points[(v + 1) % 4]
      return total + x * w - y * u
    }, 0) / 2
    if (tail < area * 0.6 || tail > area * 1.2) continue
    largest = tail
    page = points
  }
  return page
}

// At low grazing angles the near edge can be wider than the far edge by
// more than two sheet heights. Diagonal extrema then miss both far corners.
function sheetHull(pixels, width, height) {
  const left = new Int32Array(height).fill(width)
  const right = new Int32Array(height).fill(-1)
  for (const index of pixels) {
    const x = index % width, y = Math.floor(index / width)
    left[y] = Math.min(left[y], x)
    right[y] = Math.max(right[y], x)
  }
  const cross = (a, b, c) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  const hull = []
  for (let y = 0; y < 2 * height; y++) {
    const row = y < height ? y : 2 * height - 1 - y
    if (right[row] < 0) continue
    const point = [y < height ? right[row] : left[row], row]
    while (hull.length >= 2 && cross(hull.at(-2), hull.at(-1), point) <= 0) hull.pop()
    hull.push(point)
  }
  while (hull.length > 4) {
    const areas = hull.map((p, i) => Math.abs(cross(hull.at(i - 1), p, hull[(i + 1) % hull.length])))
    hull.splice(areas.indexOf(Math.min(...areas)), 1)
  }
  if (hull.length !== 4) return null
  const heights = hull.map((p, i) => p[1] + hull[(i + 1) % 4][1])
  const first = heights.indexOf(Math.min(...heights))
  return hull.slice(first).concat(hull.slice(0, first))
}

// Both the live CSS projection and the saved scan use this unit-square map.
export function pageMap(points) {
  const [a, b, c, d] = points
  const dx = b[0] - c[0], dy = b[1] - c[1]
  const ex = d[0] - c[0], ey = d[1] - c[1]
  const sx = a[0] - b[0] + c[0] - d[0], sy = a[1] - b[1] + c[1] - d[1]
  const det = dx * ey - dy * ex
  const g = (sx * ey - sy * ex) / det, f = (sy * dx - sx * dy) / det
  const ux = (1 + g) * b[0] - a[0], uy = (1 + g) * b[1] - a[1]
  const vx = (1 + f) * d[0] - a[0], vy = (1 + f) * d[1] - a[1]
  return { ux, uy, vx, vy, g, f, a }
}

export function flatten({ data, width, height }, points, aspect) {
  if (!validCorners(points, width, height)) throw Error('Invalid page corners')
  const [a, b, c, d] = points
  const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1])
  const w = Math.max(distance(a, b), distance(c, d)) + 1
  const h = aspect ? w / aspect : Math.max(distance(b, c), distance(d, a)) + 1
  const scale = Math.min(1, 1800 / Math.max(w, h))
  const outWidth = Math.max(2, Math.round(w * scale))
  const outHeight = Math.max(2, Math.round(h * scale))
  const output = new Uint8ClampedArray(outWidth * outHeight * 4)

  // Inverse perspective map from the unit square into the source quadrilateral.
  const { ux, uy, vx, vy, g, f } = pageMap(points)
  let index = 0
  for (let row = 0; row < outHeight; row++) {
    const v = row / (outHeight - 1)
    for (let col = 0; col < outWidth; col++) {
      const u = col / (outWidth - 1), z = 1 + g * u + f * v
      const x = Math.min(width - 1, Math.max(0, (a[0] + ux * u + vx * v) / z))
      const y = Math.min(height - 1, Math.max(0, (a[1] + uy * u + vy * v) / z))
      const left = Math.min(Math.floor(x), width - 2), top = Math.min(Math.floor(y), height - 2)
      const tx = x - left, ty = y - top
      const p = (top * width + left) * 4, q = p + width * 4
      for (let k = 0; k < 3; k++) {
        output[index++] = (1 - ty) * ((1 - tx) * data[p + k] + tx * data[p + k + 4]) +
          ty * ((1 - tx) * data[q + k] + tx * data[q + k + 4])
      }
      output[index++] = 255
    }
  }
  return { data: output, width: outWidth, height: outHeight }
}

// Estimate illumination locally with a summed-area table, preserving ink colour.
export function improveText({ data, width, height }) {
  const stride = width + 1
  const sums = new Uint32Array(stride * (height + 1))
  const radius = Math.max(12, Math.round(Math.min(width, height) / 22))
  for (let y = 0; y < height; y++) {
    let line = 0
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      line += (data[i] + 2 * data[i + 1] + data[i + 2]) >> 2
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + line
    }
  }
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius), bottom = Math.min(height, y + radius + 1)
    for (let x = 0; x < width; x++) {
      const l = Math.max(0, x - radius), r = Math.min(width, x + radius + 1)
      const sum = sums[bottom * stride + r] - sums[top * stride + r] -
        sums[bottom * stride + l] + sums[top * stride + l]
      const mean = sum / ((r - l) * (bottom - top))
      const gain = 240 / Math.max(115, mean)
      const i = (y * width + x) * 4
      for (let j = i; j < i + 3; j++) data[j] = (data[j] * gain - 220) * 1.32 + 220
    }
  }
}
