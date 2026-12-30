export class PointScene {
    antialiased = false;
    pinnedLoaded = true;
    options = {};
    boundsMin = [-1, -1, -1];
    boundsMax = [1, 1, 1];
    center = [0, 0, 0];
    radius = 1;
    base;
    count;

    constructor(slice, count) {
        this.count = count;
        this.base = slice.createAllocator().alloc(count);
        if (this.base < 0) throw new Error(`No room for ${count} more splats on this device`);
        slice.setIntervals(new Uint32Array([0, this.base]), 1, count);
    }

    setBounds(min, max) {
        this.boundsMin = min;
        this.boundsMax = max;
        this.center = min.map((lo, axis) => (lo + max[axis]) / 2);
        this.radius = Math.max(1e-3, 0.5 * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]));
    }

    get pinnedRanges() {
        return [{ base: this.base, count: this.count }];
    }

    update() {}
}
