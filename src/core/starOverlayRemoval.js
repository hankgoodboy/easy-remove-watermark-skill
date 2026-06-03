const DEFAULT_LOCAL_SAMPLE_RADIUS = 24;
const DEFAULT_INPAINT_RADIUS = 48;
const DEFAULT_DILATION_PASSES = 12;
const MIN_INITIAL_MASK_PIXELS = 24;
const MAX_DILATED_MASK_RATIO = 0.75;
const MIN_STAR_COMPONENT_PIXELS = 24;

function luminance(data, width, x, y) {
    const index = (y * width + x) * 4;
    return data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
}

function saturation(data, width, x, y) {
    const index = (y * width + x) * 4;
    const r = data[index] / 255;
    const g = data[index + 1] / 255;
    const b = data[index + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    return max === 0 ? 0 : (max - min) / max;
}

function cloneImageDataLike(imageData) {
    if (typeof ImageData !== 'undefined' && imageData instanceof ImageData) {
        return new ImageData(
            new Uint8ClampedArray(imageData.data),
            imageData.width,
            imageData.height
        );
    }

    return {
        width: imageData.width,
        height: imageData.height,
        data: new Uint8ClampedArray(imageData.data)
    };
}

function isInsideRegion(position, col, row) {
    return col >= 0 && row >= 0 && col < position.width && row < position.height;
}

function countMaskPixels(mask) {
    let count = 0;
    for (const value of mask) {
        if (value) count += 1;
    }
    return count;
}

function getMaskBounds(mask, width, height) {
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let row = 0; row < height; row += 1) {
        for (let col = 0; col < width; col += 1) {
            if (!mask[row * width + col]) continue;
            left = Math.min(left, col);
            top = Math.min(top, row);
            right = Math.max(right, col);
            bottom = Math.max(bottom, row);
        }
    }

    return right < left || bottom < top
        ? null
        : { left, top, right, bottom };
}

function fillExpandedMaskBounds(mask, width, height, bounds, padding = 6) {
    if (!bounds) return;
    const left = Math.max(0, bounds.left - padding);
    const top = Math.max(0, bounds.top - padding);
    const right = Math.min(width - 1, bounds.right + padding);
    const bottom = Math.min(height - 1, bounds.bottom + padding);
    for (let row = top; row <= bottom; row += 1) {
        for (let col = left; col <= right; col += 1) {
            mask[row * width + col] = 1;
        }
    }
}

function findMaskComponents(mask, width, height) {
    const visited = new Uint8Array(mask.length);
    const components = [];
    const stack = [];

    for (let index = 0; index < mask.length; index += 1) {
        if (!mask[index] || visited[index]) continue;

        stack.length = 0;
        stack.push(index);
        visited[index] = 1;

        let count = 0;
        let left = width;
        let top = height;
        let right = -1;
        let bottom = -1;
        let sumX = 0;
        let sumY = 0;
        const pixels = [];

        while (stack.length > 0) {
            const current = stack.pop();
            const row = Math.floor(current / width);
            const col = current % width;
            pixels.push(current);
            count += 1;
            sumX += col;
            sumY += row;
            left = Math.min(left, col);
            top = Math.min(top, row);
            right = Math.max(right, col);
            bottom = Math.max(bottom, row);

            const neighbors = [
                current - 1,
                current + 1,
                current - width,
                current + width
            ];
            for (const neighbor of neighbors) {
                if (neighbor < 0 || neighbor >= mask.length || visited[neighbor] || !mask[neighbor]) {
                    continue;
                }
                const neighborRow = Math.floor(neighbor / width);
                const neighborCol = neighbor % width;
                if (Math.abs(neighborRow - row) + Math.abs(neighborCol - col) !== 1) {
                    continue;
                }
                visited[neighbor] = 1;
                stack.push(neighbor);
            }
        }

        components.push({
            pixels,
            count,
            bounds: { left, top, right, bottom },
            centroid: {
                x: sumX / Math.max(1, count),
                y: sumY / Math.max(1, count)
            }
        });
    }

    return components;
}

function keepBestStarComponent(mask, width, height) {
    const components = findMaskComponents(mask, width, height)
        .filter((component) => component.count >= MIN_STAR_COMPONENT_PIXELS);
    if (components.length <= 1) {
        return {
            count: countMaskPixels(mask),
            filtered: false
        };
    }

    const centerX = (width - 1) / 2;
    const centerY = (height - 1) / 2;
    let best = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const component of components) {
        const { left, top, right, bottom } = component.bounds;
        const componentWidth = right - left + 1;
        const componentHeight = bottom - top + 1;
        const touchesOuterEdge = left === 0 || top === 0 || right === width - 1 || bottom === height - 1;
        const aspectPenalty = Math.abs(Math.log(componentWidth / Math.max(1, componentHeight))) * 20;
        const centerDistance = Math.hypot(component.centroid.x - centerX, component.centroid.y - centerY);
        const edgePenalty = touchesOuterEdge ? 200 : 0;
        const sizePenalty = Math.abs(component.count - Math.max(64, width * height * 0.08)) / 30;
        const score = edgePenalty + aspectPenalty + centerDistance + sizePenalty;

        if (score < bestScore) {
            bestScore = score;
            best = component;
        }
    }

    if (!best) {
        return {
            count: countMaskPixels(mask),
            filtered: false
        };
    }

    mask.fill(0);
    for (const pixel of best.pixels) {
        mask[pixel] = 1;
    }
    return {
        count: best.count,
        filtered: true
    };
}

function dilateMask(mask, width, height, passes) {
    for (let pass = 0; pass < passes; pass += 1) {
        const next = new Uint8Array(mask);
        for (let row = 0; row < height; row += 1) {
            for (let col = 0; col < width; col += 1) {
                if (!mask[row * width + col]) continue;
                for (let dy = -1; dy <= 1; dy += 1) {
                    for (let dx = -1; dx <= 1; dx += 1) {
                        const x = col + dx;
                        const y = row + dy;
                        if (x >= 0 && y >= 0 && x < width && y < height) {
                            next[y * width + x] = 1;
                        }
                    }
                }
            }
        }
        mask.set(next);
    }
}

function buildStarOverlayMask(imageData, position, {
    localSampleRadius = DEFAULT_LOCAL_SAMPLE_RADIUS
} = {}) {
    const { width: imageWidth, height: imageHeight, data } = imageData;
    const mask = new Uint8Array(position.width * position.height);

    for (let row = 0; row < position.height; row += 1) {
        for (let col = 0; col < position.width; col += 1) {
            const x = position.x + col;
            const y = position.y + row;
            if (x < 0 || y < 0 || x >= imageWidth || y >= imageHeight) continue;

            let localSum = 0;
            let localCount = 0;
            for (let dy = -localSampleRadius; dy <= localSampleRadius; dy += 8) {
                for (let dx = -localSampleRadius; dx <= localSampleRadius; dx += 8) {
                    const sampleX = x + dx;
                    const sampleY = y + dy;
                    if (sampleX < 0 || sampleY < 0 || sampleX >= imageWidth || sampleY >= imageHeight) {
                        continue;
                    }
                    localSum += luminance(data, imageWidth, sampleX, sampleY);
                    localCount += 1;
                }
            }

            const localAverage = localSum / Math.max(1, localCount);
            const pixelLuminance = luminance(data, imageWidth, x, y);
            const pixelSaturation = saturation(data, imageWidth, x, y);
            if (
                pixelSaturation < 0.45 &&
                pixelLuminance > Math.max(18, localAverage + 8)
            ) {
                mask[row * position.width + col] = 1;
            }
        }
    }

    const componentResult = keepBestStarComponent(mask, position.width, position.height);
    const initialMaskPixels = componentResult.count;
    if (initialMaskPixels < MIN_INITIAL_MASK_PIXELS) {
        return null;
    }

    const initialBounds = getMaskBounds(mask, position.width, position.height);
    if (!componentResult.filtered) {
        fillExpandedMaskBounds(mask, position.width, position.height, initialBounds);
    }
    dilateMask(mask, position.width, position.height, DEFAULT_DILATION_PASSES);

    const dilatedMaskPixels = countMaskPixels(mask);
    if (dilatedMaskPixels > position.width * position.height * MAX_DILATED_MASK_RATIO) {
        return null;
    }

    return {
        mask,
        initialMaskPixels,
        dilatedMaskPixels
    };
}

function inpaintMaskedRegion(imageData, position, mask, {
    radius = DEFAULT_INPAINT_RADIUS,
    iterations = 3
} = {}) {
    const output = cloneImageDataLike(imageData);
    const { width: imageWidth, height: imageHeight } = output;
    const source = new Uint8ClampedArray(imageData.data);

    for (let iteration = 0; iteration < iterations; iteration += 1) {
        const iterationSource = new Uint8ClampedArray(output.data);
        for (let row = 0; row < position.height; row += 1) {
            for (let col = 0; col < position.width; col += 1) {
                if (!mask[row * position.width + col]) continue;

                let sumR = 0;
                let sumG = 0;
                let sumB = 0;
                let sumWeight = 0;

                for (let dy = -radius; dy <= radius; dy += 1) {
                    for (let dx = -radius; dx <= radius; dx += 1) {
                        const localX = col + dx;
                        const localY = row + dy;
                        const pixelX = position.x + localX;
                        const pixelY = position.y + localY;

                        if (pixelX < 0 || pixelY < 0 || pixelX >= imageWidth || pixelY >= imageHeight) {
                            continue;
                        }
                        if (
                            isInsideRegion(position, localX, localY) &&
                            mask[localY * position.width + localX]
                        ) {
                            continue;
                        }
                        if (
                            saturation(imageData.data, imageWidth, pixelX, pixelY) < 0.5 &&
                            luminance(imageData.data, imageWidth, pixelX, pixelY) > 18
                        ) {
                            continue;
                        }

                        const distance = Math.sqrt(dx * dx + dy * dy);
                        if (distance < 1 || distance > radius) continue;

                        const weight = 1 / (distance * distance);
                        const pixelIndex = (pixelY * imageWidth + pixelX) * 4;
                        sumR += iterationSource[pixelIndex] * weight;
                        sumG += iterationSource[pixelIndex + 1] * weight;
                        sumB += iterationSource[pixelIndex + 2] * weight;
                        sumWeight += weight;
                    }
                }

                if (sumWeight <= 0) continue;

                const outputIndex = ((position.y + row) * imageWidth + (position.x + col)) * 4;
                output.data[outputIndex] = Math.round(sumR / sumWeight);
                output.data[outputIndex + 1] = Math.round(sumG / sumWeight);
                output.data[outputIndex + 2] = Math.round(sumB / sumWeight);
                output.data[outputIndex + 3] = source[outputIndex + 3];
            }
        }
    }

    return output;
}

export function removeStarOverlayWatermark(imageData, position, options = {}) {
    if (!imageData || !position || position.width <= 0 || position.height <= 0) {
        return null;
    }

    const maskResult = buildStarOverlayMask(imageData, position, options);
    if (!maskResult) {
        return null;
    }

    return {
        imageData: inpaintMaskedRegion(imageData, position, maskResult.mask, options),
        maskPixelCount: maskResult.dilatedMaskPixels,
        initialMaskPixelCount: maskResult.initialMaskPixels
    };
}
