import { float, hash, mix, positionWorldDirection, screenCoordinate, select, smoothstep, vec3 } from 'three/tsl';

const DITHER_STEPS = 1.5 / 255;

export function skyColor({ zenith, horizon, ground }, direction) {
    const elevation = direction.y;
    const up = mix(horizon, zenith, elevation.max(0).pow(0.55));
    const down = mix(horizon, ground, smoothstep(0, 0.25, elevation.negate()));
    const noise = hash(screenCoordinate.x.add(screenCoordinate.y.mul(1931)))
        .add(hash(screenCoordinate.y.add(screenCoordinate.x.mul(3407))))
        .sub(1);
    return select(elevation.greaterThanEqual(0), up, down).add(float(noise).mul(DITHER_STEPS)).max(0).pow(2.2);
}

export function skyNode({ zenith, horizon, ground }) {
    return skyColor({ zenith: vec3(...zenith), horizon: vec3(...horizon), ground: vec3(...ground) }, positionWorldDirection);
}
