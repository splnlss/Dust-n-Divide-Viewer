import { LinearFilter, SRGBColorSpace, Texture, VideoTexture } from 'three/webgpu';

// Firefox's WebGPU copyExternalImageToTexture rejects video elements, so frames go through an ImageBitmap there
const VIDEO_NEEDS_BITMAP = typeof navigator !== 'undefined' && /Firefox\//.test(navigator.userAgent);

export class VideoFrames {
    #video;
    #frameTimeS = -1;
    #copying = false;
    #bitmaps = [];
    #disposed = false;

    constructor(video) {
        this.#video = video;
        this.texture = VIDEO_NEEDS_BITMAP ? new Texture() : new VideoTexture(video);
        this.texture.colorSpace = SRGBColorSpace;
        this.texture.minFilter = this.texture.magFilter = LinearFilter;
        this.texture.generateMipmaps = false;
    }

    async update() {
        const video = this.#video;
        if (!VIDEO_NEEDS_BITMAP || this.#copying || video.readyState < 2 || video.currentTime === this.#frameTimeS) return;
        this.#copying = true;
        this.#frameTimeS = video.currentTime;
        const bitmap = await createImageBitmap(video).catch(() => null);
        this.#copying = false;
        if (!bitmap) return;
        if (this.#disposed) return bitmap.close();
        this.#bitmaps.push(bitmap);
        if (this.#bitmaps.length > 3) this.#bitmaps.shift().close();
        this.texture.image = bitmap;
        this.texture.needsUpdate = true;
    }

    dispose() {
        this.#disposed = true;
        this.texture.dispose();
        for (const bitmap of this.#bitmaps.splice(0)) bitmap.close();
    }
}
