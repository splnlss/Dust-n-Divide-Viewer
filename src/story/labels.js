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

const TITLE_TEXT_PX = 110;
const TITLE_WIDTH_PX = 2048;
const TITLE_HEIGHT_PX = 1024;

export const TITLE_ASPECT = TITLE_WIDTH_PX / TITLE_HEIGHT_PX;
export const TITLE_HEIGHT_EM = TITLE_HEIGHT_PX / TITLE_TEXT_PX;

export function titleTextTexture(text, font = 'serif') {
    const canvas = document.createElement('canvas');
    canvas.width = TITLE_WIDTH_PX;
    canvas.height = TITLE_HEIGHT_PX;
    const ctx = canvas.getContext('2d');
    ctx.font = `500 ${TITLE_TEXT_PX}px "${font}", Georgia, "Times New Roman", serif`;
    ctx.letterSpacing = `${TITLE_TEXT_PX * 0.03}px`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f1e6d8';
    ctx.fillText(text, TITLE_WIDTH_PX / 2, TITLE_HEIGHT_PX / 2);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

export function placeholderTexture(text) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 576;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f2ede4';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#d0312d';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(canvas.width, canvas.height);
    ctx.moveTo(canvas.width, 0);
    ctx.lineTo(0, canvas.height);
    ctx.stroke();
    const lines = text.split('\n');
    const px = 52;
    ctx.font = `600 ${px}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const top = canvas.height / 2 - ((lines.length - 1) * px * 1.3) / 2;
    lines.forEach((line, i) => {
        const y = top + i * px * 1.3;
        const width = ctx.measureText(line).width;
        ctx.fillStyle = '#f2ede4';
        ctx.fillRect(canvas.width / 2 - width / 2 - 16, y - px * 0.65, width + 32, px * 1.3);
        ctx.fillStyle = '#1a1a1a';
        ctx.fillText(line, canvas.width / 2, y);
    });
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return { texture, aspect: canvas.width / canvas.height };
}
