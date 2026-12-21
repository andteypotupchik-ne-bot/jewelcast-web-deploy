// Библиотека материалов для литья: плотность в г/см³, линейная усадка в %.
// Значения усреднённые по ювелирным сплавам и используются для оценки веса
// и компенсации усадки при экспорте STL / техкарты.
// keywords — дополнительные слова для поиска (цвет, английское/альтернативное название).
export const MATERIAL_GROUPS = [
  { id: 'gold', name: 'Золото' },
  { id: 'silver', name: 'Серебро' },
  { id: 'platinum', name: 'Платина и палладий' },
  { id: 'base', name: 'Цветные металлы' },
  { id: 'other', name: 'Прочее' },
]

export const DEFAULT_MATERIAL_ID = 'ag925'

export const MATERIALS = [
  // Золото
  { id: 'au999', group: 'gold', name: 'Золото 999', density: 19.3, shrinkage: 2.7, color: '#F0CC5E', roughness: 0.18, envMapIntensity: 1.6, keywords: 'желтое yellow' },
  { id: 'au916', group: 'gold', name: 'Золото 916', density: 17.8, shrinkage: 2.9, color: '#EAC45B', roughness: 0.19, envMapIntensity: 1.58, keywords: 'желтое yellow' },
  { id: 'au750', group: 'gold', name: 'Золото 750', density: 15.5, shrinkage: 3.2, color: '#E5C15A', roughness: 0.17, envMapIntensity: 1.55, keywords: 'желтое yellow' },
  { id: 'au750white', group: 'gold', name: 'Белое золото 750', density: 15.2, shrinkage: 3.2, color: '#ECE9E2', roughness: 0.14, envMapIntensity: 1.65, keywords: 'белое white' },
  { id: 'au750rose', group: 'gold', name: 'Розовое золото 750', density: 15.0, shrinkage: 3.2, color: '#E6AE98', roughness: 0.17, envMapIntensity: 1.55, keywords: 'розовое rose' },
  { id: 'au585', group: 'gold', name: 'Золото 585', density: 13.5, shrinkage: 3.5, color: '#D4AF37', roughness: 0.2, envMapIntensity: 1.5, keywords: 'желтое yellow' },
  { id: 'au585white', group: 'gold', name: 'Белое золото 585', density: 14.0, shrinkage: 3.5, color: '#E7E3DA', roughness: 0.16, envMapIntensity: 1.6, keywords: 'белое white' },
  { id: 'au585rose', group: 'gold', name: 'Розовое золото 585', density: 13.2, shrinkage: 3.5, color: '#E0A28F', roughness: 0.18, envMapIntensity: 1.5, keywords: 'розовое rose' },
  { id: 'au585red', group: 'gold', name: 'Красное золото 585', density: 13.1, shrinkage: 3.5, color: '#D48E73', roughness: 0.19, envMapIntensity: 1.48, keywords: 'красное red' },
  { id: 'au583', group: 'gold', name: 'Золото 583', density: 13.4, shrinkage: 3.5, color: '#D1AA3C', roughness: 0.21, envMapIntensity: 1.48, keywords: 'желтое yellow' },
  { id: 'au500', group: 'gold', name: 'Золото 500', density: 12.0, shrinkage: 3.8, color: '#DDB84A', roughness: 0.22, envMapIntensity: 1.45, keywords: 'желтое yellow' },
  { id: 'au375', group: 'gold', name: 'Золото 375', density: 10.9, shrinkage: 4.0, color: '#D8B356', roughness: 0.24, envMapIntensity: 1.4, keywords: 'желтое yellow' },

  // Серебро
  { id: 'ag999', group: 'silver', name: 'Серебро 999', density: 10.5, shrinkage: 4.2, color: '#E6E9ED', roughness: 0.15, envMapIntensity: 1.6, keywords: 'sterling silver' },
  { id: 'ag960', group: 'silver', name: 'Серебро 960', density: 10.5, shrinkage: 4.1, color: '#DDE1E7', roughness: 0.17, envMapIntensity: 1.55, keywords: 'sterling silver' },
  { id: 'ag925', group: 'silver', name: 'Серебро 925', density: 10.4, shrinkage: 4.0, color: '#D9DDE3', roughness: 0.18, envMapIntensity: 1.55, keywords: 'sterling silver' },
  { id: 'ag875', group: 'silver', name: 'Серебро 875', density: 10.3, shrinkage: 4.1, color: '#D3D7DE', roughness: 0.21, envMapIntensity: 1.45, keywords: 'sterling silver' },
  { id: 'ag800', group: 'silver', name: 'Серебро 800', density: 10.1, shrinkage: 4.2, color: '#CBD0D8', roughness: 0.24, envMapIntensity: 1.4, keywords: 'sterling silver' },

  // Платина и палладий
  { id: 'pt999', group: 'platinum', name: 'Платина 999', density: 21.4, shrinkage: 2.4, color: '#F0F3F8', roughness: 0.13, envMapIntensity: 1.7, keywords: 'platinum' },
  { id: 'pt950', group: 'platinum', name: 'Платина 950', density: 20.7, shrinkage: 2.5, color: '#E8ECF4', roughness: 0.15, envMapIntensity: 1.65, keywords: 'platinum' },
  { id: 'pt900', group: 'platinum', name: 'Платина 900', density: 20.1, shrinkage: 2.6, color: '#E2E6EE', roughness: 0.16, envMapIntensity: 1.6, keywords: 'platinum' },
  { id: 'pd950', group: 'platinum', name: 'Палладий 950', density: 12.0, shrinkage: 2.3, color: '#D6DAE1', roughness: 0.2, envMapIntensity: 1.45, keywords: 'palladium' },

  // Цветные металлы
  { id: 'brass', group: 'base', name: 'Латунь', density: 8.5, shrinkage: 3.8, color: '#CDB04A', roughness: 0.28, envMapIntensity: 1.25, keywords: 'brass' },
  { id: 'bronze', group: 'base', name: 'Бронза', density: 8.8, shrinkage: 3.9, color: '#B9783F', roughness: 0.32, envMapIntensity: 1.15, keywords: 'bronze' },
  { id: 'copper', group: 'base', name: 'Медь', density: 8.9, shrinkage: 4.3, color: '#C97A4E', roughness: 0.3, envMapIntensity: 1.2, keywords: 'copper' },
  { id: 'melchior', group: 'base', name: 'Мельхиор', density: 8.9, shrinkage: 4.0, color: '#DDD9CF', roughness: 0.24, envMapIntensity: 1.35, keywords: 'cupronickel' },
  { id: 'nickel-silver', group: 'base', name: 'Нейзильбер', density: 8.7, shrinkage: 4.0, color: '#C7CBD1', roughness: 0.26, envMapIntensity: 1.3, keywords: 'nickel silver' },
  { id: 'zamak', group: 'base', name: 'Цинковый сплав (ZAMAK)', density: 6.6, shrinkage: 4.4, color: '#AEB4BD', roughness: 0.34, envMapIntensity: 1.1, keywords: 'цинк цинковый zamak zinc' },

  // Прочее
  { id: 'wax', group: 'other', name: 'Воск (для печати)', density: 1.0, shrinkage: 0.5, color: '#5A9A5A', metalness: 0.05, roughness: 0.78, envMapIntensity: 0.7, keywords: 'wax' },
]
