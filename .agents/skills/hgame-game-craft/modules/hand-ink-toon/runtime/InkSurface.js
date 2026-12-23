// Ported from GameHub MessengerVisualLab InkSurface.ts; keep visual constants in sync.
import * as THREE from 'three';
/** The info pass reads these vertex channels instead of assigning one mask to every mesh. */
export function attachInkSurface(mesh, options = {}) {
    const geometry = mesh.geometry;
    const positions = geometry.getAttribute('position');
    if (!positions)
        return;
    const count = positions.count;
    if (!geometry.hasAttribute('inkSurfaceId')) {
        const ids = new Float32Array(count);
        const sourceIds = geometry.getAttribute('surfaceId');
        if (sourceIds) {
            // The source uses a per-face surface ID. Preserve that distinction in an
            // 8-bit information buffer, without shipping the source atlas/geometry.
            for (let index = 0; index < count; index += 1) {
                const raw = sourceIds.getX(index);
                const integer = raw >= 0 && raw < 1 ? Math.round(raw * 1_000_000) : Math.round(raw);
                ids[index] = ((Math.abs(integer) * 37) % 251 + 1) / 255;
            }
        }
        else {
            // Stable within the scene and well spaced in RGBA8. Different window
            // frames and wall sections get different IDs, not one ID for the world.
            ids.fill(((mesh.id * 53) % 251 + 1) / 255);
        }
        geometry.setAttribute('inkSurfaceId', new THREE.Float32BufferAttribute(ids, 1));
    }
    const contribution = THREE.MathUtils.clamp(options.contribution ?? 1, 0, 1);
    const breakup = THREE.MathUtils.clamp(options.breakup ?? 0, 0, 1);
    if (!geometry.hasAttribute('inkContribution')) {
        geometry.setAttribute('inkContribution', new THREE.Float32BufferAttribute(new Float32Array(count).fill(contribution), 1));
    }
    else if (options.contribution !== undefined) {
        const attribute = geometry.getAttribute('inkContribution');
        for (let index = 0; index < count; index += 1)
            attribute.setX(index, contribution);
        attribute.needsUpdate = true;
    }
    if (!geometry.hasAttribute('inkBreakup')) {
        geometry.setAttribute('inkBreakup', new THREE.Float32BufferAttribute(new Float32Array(count).fill(breakup), 1));
    }
    else if (options.breakup !== undefined) {
        const attribute = geometry.getAttribute('inkBreakup');
        for (let index = 0; index < count; index += 1)
            attribute.setX(index, breakup);
        attribute.needsUpdate = true;
    }
}
/** Include non-toon signage meshes that also appear in the scene's depth pass. */
export function attachInkToGroup(group, options = {}) {
    group.traverse((object) => {
        if (object instanceof THREE.Mesh)
            attachInkSurface(object, options);
    });
}
