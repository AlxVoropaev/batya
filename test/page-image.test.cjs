const assert = require('node:assert/strict')
const test = require('node:test')
const { fullFrame, validCorners, findPage, flatten, improveText } = require('../app/page-image.mjs')

function pixels(width, height, paint) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([...paint(x, y), 255], 4 * (y * width + x))
  }
  return { data, width, height }
}

test('detects bright paper, ignores a small reflection and leaves a blank scene intact', () => {
  const frame = pixels(180, 130, (x, y) => {
    const paper = x >= 42 && x <= 135 && y >= 9 && y <= 115
    const light = (paper && (x < 48 || x > 129 || y % 9)) || (x < 10 && y < 10)
    return light ? [231, 229, 208] : [54, 40, 35]
  })
  assert.deepEqual(findPage(frame), [[42, 9], [135, 9], [135, 115], [42, 115]])
  frame.data.fill(255)
  assert.equal(findPage(frame), null)
})

test('inverse perspective maps corners and centre, rejects crossed edges', () => {
  const frame = pixels(101, 101, (x, y) => [x, y, 150])
  assert.deepEqual(flatten(frame, fullFrame(101, 101)), frame)
  const corners = [[25, 10], [75, 10], [100, 90], [0, 90]]
  const { data, width, height } = flatten(frame, corners)
  for (const [i, [x, y]] of fullFrame(width, height).entries()) {
    const offset = (y * width + x) * 4
    assert.deepEqual([...data.slice(offset, offset + 2)], corners[i])
  }
  const mid = 4 * (Math.floor(height / 2) * width + Math.floor(width / 2))
  assert.equal(data[mid], 50)
  assert.ok(Math.abs(data[mid + 1] - (10 + 80 / 3)) <= 1)
  assert.equal(validCorners([corners[1], corners[0], corners[2], corners[3]], 101, 101), false)
})

test('corrects uneven light without turning blue strokes grey', () => {
  const frame = pixels(120, 80, (x, y) => {
    if (y === 40) return [20, 45, 98]
    const paper = x < 60 ? 140 : 235
    return [paper, paper, paper]
  })
  improveText(frame)
  assert.ok(Math.abs(frame.data[80] - frame.data[400]) < 5)
  const ink = (40 * 120 + 20) * 4
  assert.ok(frame.data[ink + 2] > frame.data[ink] + 50)
  assert.equal(frame.data[ink + 3], 255)
})
