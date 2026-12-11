import * as THREE from 'three'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

// Как "Smooth by angle" в Fusion: рёбра с углом больше порога остаются острыми,
// более пологие переходы получают общие нормали и выглядят гладко.
export const AUTO_SMOOTH_ANGLE_DEG = 30

export function applyAutoSmoothNormals(geometry, angleDeg = AUTO_SMOOTH_ANGLE_DEG) {
  return toCreasedNormals(geometry, THREE.MathUtils.degToRad(angleDeg))
}
