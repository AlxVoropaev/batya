export const exercise = {
  id: 'walk', childId: 'demo-child', version: 1, source: 'parent',
  title: 'Половина пути', dueAt: null, cancelled: false,
  text: 'У Лены 18 км пути. Она прошла половину. Сколько километров осталось? Объясни свой ответ.'
}
export const reading = {
  id: 'river', childId: exercise.childId, version: 1, source: 'parent', kind: 'reading',
  title: 'Чтение у реки', dueAt: null, cancelled: false,
  text: 'Утром Дима и Аня дошли до реки. Там они увидели старый деревянный мост. Они хотели перейти на другой берег, но начался сильный дождь. Ребята вернулись в дом и нарисовали реку по памяти.',
  questions: ['Что ребята увидели у реки?', 'Почему ребята вернулись домой?']
}
