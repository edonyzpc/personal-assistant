export async function cooperativeSortInPlace<T, F>(
    values: T[],
    compare: (left: T, right: T) => number,
    checkpoint: () => Promise<F | null>,
): Promise<F | null> {
    if (values.length < 2) return null;
    let source = values;
    let target = new Array<T>(values.length);
    for (let width = 1; width < values.length; width *= 2) {
        for (let start = 0; start < values.length; start += width * 2) {
            const middle = Math.min(start + width, values.length);
            const end = Math.min(start + width * 2, values.length);
            let left = start;
            let right = middle;
            let write = start;
            while (left < middle || right < end) {
                if (right >= end || (left < middle && compare(source[left], source[right]) <= 0)) {
                    target[write++] = source[left++];
                } else {
                    target[write++] = source[right++];
                }
                const failure = await checkpoint();
                if (failure) return failure;
            }
        }
        const swap = source;
        source = target;
        target = swap;
    }
    if (source !== values) {
        for (let index = 0; index < source.length; index += 1) {
            values[index] = source[index];
            const failure = await checkpoint();
            if (failure) return failure;
        }
    }
    return null;
}
