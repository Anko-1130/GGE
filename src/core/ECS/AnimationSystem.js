export const AnimationSystem = Object.freeze({
  update(world, deltaTime) {
    for (const [, renderable, spin] of world.query("Renderable", "Spin")) {
      if (renderable.object?.rotation) renderable.object.rotation.y += spin.radiansPerSecond * deltaTime;
    }
  }
});