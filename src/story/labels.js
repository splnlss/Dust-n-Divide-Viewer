import { CanvasTexture, Sprite, SpriteNodeMaterial, SRGBColorSpace } from 'three/webgpu';

const LABEL_PX = 64;

export function labelTexture(text) {
    const lines = text.split('\n');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const font = `600 ${LABEL_PX}px system-ui, sans-serif`;
    const lineHeight = LABEL_PX * 1.25;
    ctx.font = font;
    const pad = LABEL_PX * 0.5;
    canvas.width = Math.ceil(Math.max(...lines.map((line) => ctx.measureText(line).width)) + pad * 2);
    canvas.height = Math.ceil(LABEL_PX * 1.6 + lineHeight * (lines.length - 1));
    ctx.font = font;
    ctx.fillStyle = 'rgba(12, 12, 16, 0.72)';
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, Math.min(canvas.height / 2, LABEL_PX * 0.8));
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const top = canvas.height / 2 - (lineHeight * (lines.length - 1)) / 2 + LABEL_PX * 0.05;
    lines.forEach((line, i) => ctx.fillText(line, canvas.width / 2, top + i * lineHeight));
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return { texture, aspect: canvas.width / canvas.height, heightEm: canvas.height / LABEL_PX };
}

export function labelSprite(text, heightM) {
    const { texture, aspect } = labelTexture(text);
    const sprite = new Sprite(new SpriteNodeMaterial({ map: texture, transparent: true, depthWrite: false }));
    sprite.scale.set(heightM * aspect, heightM, 1);
    return sprite;
}
