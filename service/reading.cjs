// The three fields stay in the local chat. Only the overall check is synced.
function readingParts(text) {
  if (typeof text !== 'string') return null
  const match = /^Пересказ:[ \t]*([\s\S]*?)\r?\nОтвет 1:[ \t]*([\s\S]*?)\r?\nОтвет 2:[ \t]*([\s\S]*)$/.exec(text)
  const parts = match?.slice(1).map(s => s.trim())
  return parts?.every(Boolean) ? parts : null
}
module.exports = { readingParts }
