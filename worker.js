importScripts('./libs/domparser_bundle.js')
var DOMParser = xmldom.DOMParser
importScripts('./three/build/three.js')
importScripts('./libs/CSGMesh.js')
importScripts('./three/examples/js/loaders/SVGLoader.js')

var loader = new THREE.SVGLoader()

var construction, quality, base, union

//How far the base sticks out past the letters, which is also its corner radius
const BASE_MARGIN = 6
//How thick the base is, and how far its top face sits above the letters' bottom.
//The letters need to sink into it by a real amount or they barely fuse to it
const BASE_HEIGHT = 7
const BASE_TOP = 0.5

async function createModel() {
    //Build the first set of meshes
    var firstGroups = []
    for (var i in construction.first) {
        //Get the number of profiles to make
        var profiles = construction.first[i].profiles
        //Make each profile and add it to the array
        for (var j = 1; j <= profiles; j++) {
            let obj = await createExtrusion(construction.first[i].letter + profiles + "-" + j,
                construction.lastWidth, construction.first[i].pos, false, quality, "first" + firstGroups.length)
            firstGroups.push(obj)
        }
    }

    //Build the second set of meshes
    var lastGroups = []
    for (var i in construction.last) {
        //Get the number of profiles to make
        var profiles = construction.last[i].profiles
        //Make each profile and add it to the array
        for (var j = 1; j <= profiles; j++) {
            let obj = await createExtrusion(construction.last[i].letter + profiles + "-" + j,
                construction.firstWidth, construction.last[i].pos, true, quality, "last" + lastGroups.length)
            lastGroups.push(obj)
        }
    }

    //Materials for final shapes
    let material = new THREE.MeshPhongMaterial({
        color: 0x2150CE,
        side: THREE.FrontSide,
        emissive: 0x0f0f0f
    })

    let materialUnion = null

    if (union) {
        //Different material if unioning after
        material = new THREE.MeshPhongMaterial({
            color: 0xAAAA00,
            side: THREE.FrontSide,
            transparent: true,
            opacity: .7,
            emissive: 0x0f0f0f
        })
        materialUnion = new THREE.MeshPhongMaterial({
            color: 0x2150CE,
            side: THREE.FrontSide,
            emissive: 0x0f0f0f
        })
    }

    //Make the object to be unioned if needed
    let unionMesh = null
    let unionMatrix = null

    //Every XZ point the finished letters occupy, so the base can be fitted to them
    let footprint = []

    //Perform intersects
    while(firstGroups.length > 0) {
        //Get the source and the mask. The two arrays are built letter by letter and
        //main.js gives matched letters the same number of profiles, so taking them in
        //order pairs profile P of a letter with profile P of the letter it is matched
        //against. Both halves then land in the same slot and overlap into one solid.
        let src = firstGroups.shift()
        let mask = lastGroups.shift()
        //Save where they are
        src.updateMatrixWorld()
        mask.updateMatrixWorld()
        
        //Convert to BSP
        let a = CSG.fromMesh(src)
        let b = CSG.fromMesh(mask)
        
        //Perform operation and convert to meshes
        let result = a.intersect(b)
        let toAdd = CSG.toMesh(result, mask.matrix, material)
        toAdd.geometry = stitch(toAdd.geometry)

        //Record where this letter landed. The CSG polygons are already in world space
        for (let p of result.polygons) {
            for (let v of p.vertices) {
                footprint.push([v.pos.x, v.pos.z])
            }
        }
        //Boil it back down to a hull as we go, so long words do not pile up a million points.
        //The hull of everything is the same either way
        let reduced = convexHull(footprint)
        if (reduced.length >= 3) {
            footprint = reduced
        }

        //Change out meshes
        postMessage({type: "Del", name: src.name})
        postMessage({type: "Del", name: mask.name})
        postMessage({type: "Add", geometry: toAdd.toJSON()})

        if (union) {
            if (unionMesh) {
                unionMesh = unionMesh.union(result)
            } else {
                unionMesh = result
                unionMatrix = mask.matrix
            }
        }
    }

    material = new THREE.MeshPhongMaterial({
        color: 0x11207E,
        side: THREE.FrontSide,
        emissive: 0x0f0f0f
    })

    if (base) {
        //Fit the base to the letters, falling back to a plain slab if that fails
        let baseMesh = createBase(footprint, material)
        if (!baseMesh) {
            const baseGeometry = new THREE.BoxGeometry(construction.firstWidth + 12, BASE_HEIGHT, construction.lastWidth + 12)
            baseGeometry.translate(0, BASE_TOP - BASE_HEIGHT / 2, 0)
            baseMesh = new THREE.Mesh(baseGeometry, material)
        }
        postMessage({type: "Add", geometry: baseMesh.toJSON()})
        if (union) {
            //Save where it is
            baseMesh.updateMatrixWorld()

            //Convert to BSP
            let a = CSG.fromMesh(baseMesh)

            //Perform operation
            if (unionMesh) {
                unionMesh = unionMesh.union(a)
            } else {
                unionMesh = a
                unionMatrix = baseMesh.matrix
            }
        }
    }

    if (union) {
        console.log("Adding Union stuff")
        let toAdd = CSG.toMesh(unionMesh, unionMatrix, materialUnion)
        toAdd.geometry = stitch(toAdd.geometry)
        postMessage({type: "Clear"})
        postMessage({type: "Add", geometry: toAdd.toJSON()})
    }

    postMessage({type: "Done"})
}

//Convex hull of a list of [x, y] points, counter-clockwise (Andrew's monotone chain)
function convexHull(points) {
    if (points.length < 3) {
        return []
    }
    const sorted = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    const lower = []
    for (const p of sorted) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
            lower.pop()
        }
        lower.push(p)
    }

    const upper = []
    for (let i = sorted.length - 1; i >= 0; i--) {
        const p = sorted[i]
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
            upper.pop()
        }
        upper.push(p)
    }

    //The endpoints are shared between the two halves
    lower.pop()
    upper.pop()
    return lower.concat(upper)
}

//Measures the straight band which holds every point when laid along the given angle.
//u runs down the length of the band, v across it
function measureBand(hull, angle, margin) {
    const ux = Math.cos(angle)
    const uy = Math.sin(angle)
    const vx = -uy
    const vy = ux
    let pMin = Infinity, pMax = -Infinity
    for (const point of hull) {
        const p = point[0] * vx + point[1] * vy
        if (p < pMin) pMin = p
        if (p > pMax) pMax = p
    }
    //Half the width of the widest letter sets how far the band's spine has to reach,
    //and the margin on top of that is the radius everything gets rounded by
    const pMid = (pMin + pMax) / 2
    const reach = (pMax - pMin) / 2
    const radius = reach + margin

    //Pull the end caps in as far as they will go while still clearing every letter by
    //the margin. A letter sitting off to one side needs less room at the end than one
    //sitting on the spine
    let capMin = Infinity, capMax = -Infinity
    for (const point of hull) {
        const t = point[0] * ux + point[1] * uy
        const p = point[0] * vx + point[1] * vy - pMid
        const slack = Math.sqrt(Math.max(0, reach * reach - p * p))
        if (t + slack < capMin) capMin = t + slack
        if (t - slack > capMax) capMax = t - slack
    }
    //A blob rather than a run of letters, so the two caps collapse into one circle
    if (capMax < capMin) {
        capMin = capMax = (capMin + capMax) / 2
    }

    const length = capMax - capMin
    return {
        angle, ux, uy, vx, vy, pMid, capMin, capMax, radius, length,
        //Area of the stadium this would produce, which is what we are minimising
        area: 2 * radius * length + Math.PI * radius * radius
    }
}

//Finds the angle whose band wraps the letters most tightly
function bestBand(hull, margin) {
    let best = null
    const consider = (angle) => {
        const band = measureBand(hull, angle, margin)
        if (!best || band.area < best.area) {
            best = band
        }
    }
    //Start from the hull's own edge directions, which is where the tightest band nearly always lies
    for (let i = 0; i < hull.length; i++) {
        const next = hull[(i + 1) % hull.length]
        consider(Math.atan2(next[1] - hull[i][1], next[0] - hull[i][0]))
    }
    //Then nudge either side of the winner, in case the letters are not quite edge-aligned
    let step = Math.PI / 180
    for (let i = 0; i < 8; i++) {
        const angle = best.angle
        consider(angle - step)
        consider(angle + step)
        step /= 2
    }
    return best
}

//Traces a stadium: two parallel sides of constant width, closed off by semi-circular ends
function stadiumOutline(band, segments) {
    const outline = []
    const heading = Math.atan2(band.uy, band.ux)
    const capAt = (t) => [
        band.ux * t + band.vx * band.pMid,
        band.uy * t + band.vy * band.pMid
    ]
    //Round off the far end, then the near one. The straight sides fall out of joining them up
    for (const [centre, from] of [[capAt(band.capMax), heading - Math.PI / 2],
                                  [capAt(band.capMin), heading + Math.PI / 2]]) {
        for (let i = 0; i <= segments; i++) {
            const angle = from + Math.PI * i / segments
            const point = [
                centre[0] + Math.cos(angle) * band.radius,
                centre[1] + Math.sin(angle) * band.radius
            ]
            //A band with no length collapses to a circle, which would repeat points at the seam
            const previous = outline[outline.length - 1]
            if (previous && Math.hypot(point[0] - previous[0], point[1] - previous[1]) < 1e-6) {
                continue
            }
            outline.push(point)
        }
    }
    return outline
}

//Builds a slab that hugs the given XZ footprint instead of squaring it off
function createBase(footprint, material) {
    const hull = convexHull(footprint)
    if (hull.length < 3) {
        return null
    }
    const outline = stadiumOutline(bestBand(hull, BASE_MARGIN), 32)
    if (outline.length < 3) {
        return null
    }

    //The outline is in XZ, so it gets drawn flat and stood up afterwards
    const shape = new THREE.Shape()
    shape.moveTo(outline[0][0], outline[0][1])
    for (let i = 1; i < outline.length; i++) {
        shape.lineTo(outline[i][0], outline[i][1])
    }
    shape.closePath()

    const geometry = new THREE.ExtrudeGeometry(shape, {
        bevelEnabled: false,
        steps: 1,
        depth: BASE_HEIGHT
    })
    //Lay the extrusion down so it hangs below the letters
    geometry.rotateX(Math.PI / 2)
    geometry.translate(0, BASE_TOP, 0)

    //Plain buffer geometry, so the mesh survives being sent to the main thread as raw vertices
    return new THREE.Mesh(new THREE.BufferGeometry().fromGeometry(geometry), material)
}

//csg.js hands back a triangle soup. Every polygon carries its own copy of its corners, and
//neighbouring polygons get clipped by different planes, so a long edge on one side of a seam
//meets several short ones on the other. The surface is closed as a shape but not as a mesh,
//and a slicer walking it loses the thread along every unmatched seam - which is what the
//white streaks in the sliced preview are. So: weld the corners, split any edge that has a
//corner sitting partway along it, then patch whatever boundary loops are left over.
const STITCH_EPS = 1e-4

function stitch(geometry) {
    //Pull the triangles out, whichever kind of geometry CSG handed us
    let positions = []
    if (geometry.isBufferGeometry) {
        const attr = geometry.attributes.position
        const index = geometry.index
        const count = index ? index.count : attr.count
        for (let i = 0; i < count; i++) {
            const j = index ? index.getX(i) : i
            positions.push([attr.getX(j), attr.getY(j), attr.getZ(j)])
        }
    } else {
        for (const face of geometry.faces) {
            for (const key of ['a', 'b', 'c']) {
                const v = geometry.vertices[face[key]]
                positions.push([v.x, v.y, v.z])
            }
        }
    }

    //Weld corners that are in the same place
    const verts = []
    const grid = new Map()
    const cellKey = (x, y, z) => x + "," + y + "," + z
    function vertexAt(p) {
        const cx = Math.round(p[0] / STITCH_EPS)
        const cy = Math.round(p[1] / STITCH_EPS)
        const cz = Math.round(p[2] / STITCH_EPS)
        //Look at the neighbouring cells too, or corners either side of a cell edge never meet
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                for (let dz = -1; dz <= 1; dz++) {
                    const bucket = grid.get(cellKey(cx + dx, cy + dy, cz + dz))
                    if (!bucket) continue
                    for (const i of bucket) {
                        const v = verts[i]
                        if (Math.abs(v[0] - p[0]) < STITCH_EPS &&
                            Math.abs(v[1] - p[1]) < STITCH_EPS &&
                            Math.abs(v[2] - p[2]) < STITCH_EPS) {
                            return i
                        }
                    }
                }
            }
        }
        const id = verts.length
        verts.push(p)
        const key = cellKey(cx, cy, cz)
        let bucket = grid.get(key)
        if (!bucket) {
            grid.set(key, bucket = [])
        }
        bucket.push(id)
        return id
    }
    let faces = []
    for (let i = 0; i + 2 < positions.length; i += 3) {
        const f = [vertexAt(positions[i]), vertexAt(positions[i + 1]), vertexAt(positions[i + 2])]
        //Drop anything that collapsed to a line
        if (f[0] != f[1] && f[1] != f[2] && f[0] != f[2]) {
            faces.push(f)
        }
    }

    //Index the corners by coarse cell so an edge only has to look at what is near it
    const CELL = 1
    const lookup = new Map()
    verts.forEach((v, i) => {
        const key = cellKey(Math.floor(v[0] / CELL), Math.floor(v[1] / CELL), Math.floor(v[2] / CELL))
        let bucket = lookup.get(key)
        if (!bucket) {
            lookup.set(key, bucket = [])
        }
        bucket.push(i)
    })
    function cornersNear(a, b) {
        const found = new Set()
        for (let x = Math.floor(Math.min(a[0], b[0]) / CELL) - 1; x <= Math.floor(Math.max(a[0], b[0]) / CELL) + 1; x++) {
            for (let y = Math.floor(Math.min(a[1], b[1]) / CELL) - 1; y <= Math.floor(Math.max(a[1], b[1]) / CELL) + 1; y++) {
                for (let z = Math.floor(Math.min(a[2], b[2]) / CELL) - 1; z <= Math.floor(Math.max(a[2], b[2]) / CELL) + 1; z++) {
                    const bucket = lookup.get(cellKey(x, y, z))
                    if (bucket) {
                        for (const i of bucket) found.add(i)
                    }
                }
            }
        }
        return found
    }

    //Split edges that have corners sitting partway along them. One split can expose another,
    //so keep going until nothing changes
    for (let pass = 0; pass < 12; pass++) {
        const next = []
        let splits = 0
        for (const face of faces) {
            let worst = null
            for (let i = 0; i < 3; i++) {
                const a = verts[face[i]], b = verts[face[(i + 1) % 3]]
                const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2]
                const lengthSq = dx * dx + dy * dy + dz * dz
                if (lengthSq < STITCH_EPS * STITCH_EPS) continue
                const hits = []
                for (const c of cornersNear(a, b)) {
                    if (c == face[0] || c == face[1] || c == face[2]) continue
                    const p = verts[c]
                    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / lengthSq
                    if (t <= 1e-7 || t >= 1 - 1e-7) continue
                    const ox = a[0] + dx * t - p[0], oy = a[1] + dy * t - p[1], oz = a[2] + dz * t - p[2]
                    if (ox * ox + oy * oy + oz * oz > STITCH_EPS * STITCH_EPS) continue
                    hits.push([t, c])
                }
                if (hits.length && (!worst || hits.length > worst.hits.length)) {
                    worst = {edge: i, hits: hits}
                }
            }
            if (!worst) {
                next.push(face)
                continue
            }
            //Fan the extra corners back into the triangle
            worst.hits.sort((p, q) => p[0] - q[0])
            const tip = face[(worst.edge + 2) % 3]
            let from = face[worst.edge]
            for (const hit of worst.hits) {
                next.push([from, hit[1], tip])
                from = hit[1]
            }
            next.push([from, face[(worst.edge + 1) % 3], tip])
            splits++
        }
        faces = next
        if (!splits) break
    }

    //Anything still unmatched forms a loop around a hole. Cap each one off
    const unmatched = new Map()
    for (const face of faces) {
        for (let i = 0; i < 3; i++) {
            const a = face[i], b = face[(i + 1) % 3]
            if (unmatched.has(b + "|" + a)) {
                unmatched.delete(b + "|" + a)
            } else {
                unmatched.set(a + "|" + b, [a, b])
            }
        }
    }
    const step = new Map()
    for (const edge of unmatched.values()) {
        step.set(edge[0], edge[1])
    }
    while (step.size) {
        const start = step.keys().next().value
        const loop = []
        let at = start
        while (step.has(at)) {
            loop.push(at)
            const to = step.get(at)
            step.delete(at)
            at = to
            if (at == start) break
        }
        //Wound the other way round, so the cap faces out of the hole
        for (let i = 1; i + 1 < loop.length; i++) {
            faces.push([loop[0], loop[i + 1], loop[i]])
        }
    }

    const stitched = new THREE.BufferGeometry()
    const array = new Float32Array(faces.length * 9)
    faces.forEach((face, f) => {
        for (let i = 0; i < 3; i++) {
            const v = verts[face[i]]
            array[f * 9 + i * 3] = v[0]
            array[f * 9 + i * 3 + 1] = v[1]
            array[f * 9 + i * 3 + 2] = v[2]
        }
    })
    stitched.setAttribute('position', new THREE.BufferAttribute(array, 3))
    stitched.computeVertexNormals()
    return stitched
}

//tag makes the preview mesh name unique, since the same letter can appear more than once
async function createExtrusion(name, depth, pos, doSide, highQuality=false, tag) {
    return new Promise((res, rej) => {
        name = "./letters/" + name + ".svg"
        loader.load(name, async (data) => {
            //Get data in and out prepared
            const paths = data.paths
            //Extrusion settings
            const extrudeSettings = {
                curveSegments: highQuality ? 30 : 7,
                bevelEnabled: false,
                steps: 2,
                depth: depth
            }

            //Get this path and make it shapes
            const path = paths[0]
            const shapes = path.toShapes(true);

            //Material settings
            const material = new THREE.MeshPhongMaterial({
                color: (doSide ? 0x500000 : 0x005000),
                side: THREE.FrontSide,
                //wireframe: true,
                transparent: true,
                opacity: .7,
                emissive: 0x0f0f0f
            })

            //Make each shape a mesh
            const shape = shapes[0]
            const geometry = new THREE.ExtrudeGeometry(shape, extrudeSettings)
            geometry.computeBoundingBox()
            const mesh = new THREE.Mesh(geometry, material)
            mesh.name = name + tag

            if (doSide) {
                mesh.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), Math.PI / 2)
                mesh.translateX(pos - (construction.lastWidth ? construction.lastWidth : 0) / 2)
                mesh.translateZ(-depth / 2)
                postMessage({type: "Add", geometry: mesh.toJSON(), after: {
                    r: Math.PI / 2,
                    x: pos - (construction.lastWidth ? construction.lastWidth : 0) / 2,
                    y: 0,
                    z: -depth / 2
                }})
            } else {
                mesh.translateX(pos - (construction.firstWidth ? construction.firstWidth : 0) / 2)
                mesh.translateZ(-depth / 2)
                postMessage({type: "Add", geometry: mesh.toJSON(), after: {
                    x: pos - (construction.firstWidth ? construction.firstWidth : 0) / 2,
                    y: 0,
                    z: -depth / 2
                }})
            }
            
            res(mesh)
        })
    })
}

onmessage = function(m) {
    construction = m.data[0]
    base = m.data[1]
    quality = m.data[2]
    union = m.data[3]
    createModel()
}