"""Shot-local border arbitration. Geometry in EPSG:3857."""
import hashlib
import json
import math
import os
import struct
import sys

# Limit BLAS thread pools before importing NumPy/SciPy to avoid virtual memory commit failure on Windows hosts.
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
os.environ.setdefault('OMP_NUM_THREADS', '1')
from dataclasses import dataclass
from functools import lru_cache
from itertools import chain
from pathlib import Path
from urllib.request import urlopen
from urllib.error import HTTPError

import numpy as np
import shapely as sh
from shapely.geometry import Polygon, Point, LineString, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import split, nearest_points

ROOT = Path(__file__).resolve().parents[1]
R = 6378137.0


def polygons(g):
    if g.geom_type == 'Polygon':
        return [] if g.is_empty else [g]
    return [p for part in getattr(g, 'geoms', []) for p in polygons(part)]


def clean(g):
    return sh.union_all(polygons(sh.make_valid(g)))


def _safe_union_all(geoms):
    try:
        return clean(sh.union_all(geoms))
    except sh.GEOSException:
        return clean(sh.union_all([sh.make_valid(g) for g in geoms], grid_size=1.0))


def _safe_difference(a, b):
    try:
        return clean(a.difference(b))
    except sh.GEOSException:
        return clean(sh.difference(sh.make_valid(a), sh.make_valid(b), grid_size=1.0))


def _safe_intersection(a, b):
    try:
        return clean(a.intersection(b))
    except sh.GEOSException:
        return clean(sh.intersection(sh.make_valid(a), sh.make_valid(b), grid_size=1.0))


def _ground_area_km2(geom):
    cy = 0.5 * (geom.bounds[1] + geom.bounds[3])
    lat = 2.0 * math.atan(math.exp(cy / 6378137.0)) - math.pi * 0.5
    c = math.cos(lat)
    return geom.area * (c * c) / 1e6


def _attach_coastal_islets(owner_geom, ceded_by_recipient, max_ground_km2=8500.0, max_ground_dist_m=160000.0):
    """Attach small coastal islands (including island chains) adjacent to ceded mainland directly to that recipient."""
    all_ceded = [g for geoms in ceded_by_recipient.values() for g in geoms if not g.is_empty]
    if not all_ceded:
        return {}
    sub = clean(_safe_union_all(all_ceded))
    sh.prepare(sub)
    remaining, cut_remainders = [], []
    for part in polygons(owner_geom):
        # A cut can leave a small mainland fragment. Only whole source components can follow the coast.
        if sub.intersects(part) and sub.relate_pattern(part, 'T********'):
            cut_remainders.extend(polygons(_safe_difference(part, sub)))
        else:
            remaining.append(part)
    if not remaining:
        return {}
    rec_geoms = {rec: list(geoms) for rec, geoms in ceded_by_recipient.items()}
    attached = {}
    changed = True
    while changed and remaining:
        changed = False
        next_remaining = []
        for p in remaining:
            if _ground_area_km2(p) > max_ground_km2:
                next_remaining.append(p)
                continue
            cy = 0.5 * (p.bounds[1] + p.bounds[3])
            lat = 2.0 * math.atan(math.exp(cy / 6378137.0)) - math.pi * 0.5
            max_merc_dist = max_ground_dist_m / max(0.2, math.cos(lat))
            best_rec = None
            best_ceded_dist = max_merc_dist
            for rec, geoms in rec_geoms.items():
                for g in geoms:
                    d = p.distance(g)
                    if d < best_ceded_dist:
                        best_ceded_dist = d
                        best_rec = rec
            if best_rec is None:
                next_remaining.append(p)
                continue
            min_keep_dist = min((p.distance(q) for q in chain(cut_remainders, remaining)
                                 if q is not p and q.area > p.area * 2.0), default=float('inf'))
            if best_ceded_dist < min_keep_dist:
                attached.setdefault(best_rec, []).append(p)
                rec_geoms.setdefault(best_rec, []).append(p)
                changed = True
            else:
                next_remaining.append(p)
        remaining = next_remaining
    return attached


def display_rings(g):
    # Only the animated overlay is simplified. Pricing and the ratified borders use g.
    polys = polygons(g)
    if len(polys) > 150:
        major = [p for p in polys if p.area >= 1e8]
        if not major:
            major = sorted(polys, key=lambda p: p.area, reverse=True)[:120]
        elif len(major) > 120:
            major = sorted(major, key=lambda p: p.area, reverse=True)[:120]
        return [list(r.coords) for p in major for sp in polygons(p.simplify(250, preserve_topology=False))
                for r in [sp.exterior, *sp.interiors] if len(r.coords) >= 4]
    return [list(r.coords) for p in polygons(g.simplify(45, preserve_topology=True))
            for r in [p.exterior, *p.interiors]]


def display_lines(g):
    if g.geom_type == 'LineString':
        return [list(g.simplify(20).coords)] if g.length > 1 else []
    return [line for part in getattr(g, 'geoms', []) for line in display_lines(part)]


def project(x, y):
    return R*np.radians(x), R*np.arcsinh(np.tan(np.radians(np.clip(y, -85.05113, 85.05113))))


def _build_country_index(country):
    parts = polygons(country)
    if not parts:
        return None
    return parts, sh.STRtree(parts)


def _dissolve_touching(kept, added):
    """Union polygons touching newly added regions so shared national seams vanish while distant islands stay fast."""
    if not added:
        return _country_from_polys(kept)
    boxes = [p.bounds for p in added]
    touching, untouched = [], []
    for p in kept:
        px0, py0, px1, py1 = p.bounds
        if any(not (px1 < bx0 - 50.0 or px0 > bx1 + 50.0 or py1 < by0 - 50.0 or py0 > by1 + 50.0) for bx0, by0, bx1, by1 in boxes):
            touching.append(clean(p) if not p.is_valid else p)
        else:
            untouched.append(p)
    merged_local = polygons(clean(sh.union_all(touching + [clean(a) if not a.is_valid else a for a in added])))
    combined = untouched + merged_local
    return sh.multipolygons(combined) if len(combined) > 1 else (combined[0] if combined else Polygon())


def _country_from_polys(polys):
    valid = []
    for p in polys:
        if p.is_empty:
            continue
        if p.is_valid:
            valid.append(p)
        else:
            valid.extend(polygons(sh.make_valid(p)))
    if not valid:
        return Polygon()
    if len(valid) == 1:
        return valid[0]
    if len(valid) > 400:
        return sh.multipolygons(valid)
    mp = sh.multipolygons(valid)
    return mp if mp.is_valid else clean(sh.union_all(valid))


def survey_tolerance(south, north):
    half_step = R*math.radians(.000005)
    return math.hypot(.5+half_step, .5+half_step*math.cosh(max(abs(south),abs(north))/R))+.02


def fit_to_country(geom, country, outline, index=None, local=False):
    """Reconcile metre-quantized, five-decimal GeoJSON with the projected country footprint."""
    if geom.is_empty:
        return geom
    west, south, east, north = geom.bounds
    tolerance = survey_tolerance(south, north)
    rx0, ry0, rx1, ry1 = west-2*tolerance, south-2*tolerance, east+2*tolerance, north+2*tolerance
    if index is not None:
        parts, tree = index
        window = sh.box(rx0, ry0, rx1, ry1)
        hits = tree.query(window)
        if not len(hits):
            return Polygon()
        hit_parts = [parts[int(idx)] for idx in hits]
        if len(hit_parts) == 1:
            sh.prepare(hit_parts[0])
            if sh.covers(hit_parts[0], window):
                return geom
        if local:
            clipped = [sh.clip_by_rect(part, rx0, ry0, rx1, ry1) for part in hit_parts]
            local_country = sh.union_all([g if g.is_valid else clean(g) for g in clipped])
            if local_country.is_empty:
                return Polygon()
        else:
            local_country = hit_parts[0] if len(hit_parts) == 1 else sh.union_all(hit_parts)
        nearby = sh.clip_by_rect(local_country.boundary, rx0, ry0, rx1, ry1)
        if not nearby.is_empty:
            geom = clean(sh.snap(geom, nearby, tolerance))
        return geom if local_country.covers(geom) else clean(geom.intersection(local_country))
    nearby = sh.clip_by_rect(outline, rx0, ry0, rx1, ry1)
    if not nearby.is_empty:
        geom = clean(sh.snap(geom,nearby,tolerance))
    return geom if country.covers(geom) else clean(geom.intersection(country))


def bend_offsets(path, normals, arc, controls, clearance, rng, sample_cost):
    from scipy.special import logsumexp
    """Choose broad, smooth bends jointly. Each transition is priced along its entire arc."""
    spacing = np.mean(np.diff(arc[controls]))
    offsets = spacing*.30*np.linspace(-1,1,7)
    # Each control has a preferred direction and excursion. Strong evidence can override either.
    targets = rng.uniform(.25,1,len(controls))*rng.choice([-1,1],len(controls))
    transitions = []
    totals = np.full(len(offsets),np.inf)
    middle = len(offsets)//2
    totals[middle] = 0
    blends = []
    # T is relative to the typical cost of one broad bend, independent of projection units.
    segment_cost = np.sum(np.diff(arc)*sample_cost((path[1:]+path[:-1])*.5))/(len(controls)-1)
    temperature = max(1e-12,.025*segment_cost)
    for segment,(left,right) in enumerate(zip(controls[:-1],controls[1:])):
        idx = slice(left,right+1)
        phase = (arc[idx]-arc[left])/(arc[right]-arc[left])
        mix = .5-.5*np.cos(np.pi*phase)
        blends.append(mix)
        lateral = offsets[:,None,None]*(1-mix)+offsets[None,:,None]*mix
        lateral = np.clip(lateral,-clearance[idx],clearance[idx])
        curves = path[idx]+lateral[...,None]*normals[idx]
        lengths = np.linalg.norm(np.diff(curves,axis=-2),axis=-1)
        cost = np.sum(lengths*sample_cost((curves[:,:,1:]+curves[:,:,:-1])*.5),axis=-1)
        reference = cost[middle,middle]
        preference = .38*reference*(offsets/offsets[-1]-targets[segment+1])**2
        scores = totals[:,None]+cost+preference
        transitions.append(scores)
        totals = -temperature*logsumexp(-scores/temperature,axis=0)
    state = middle
    result = np.zeros(len(path))
    for i in reversed(range(len(transitions))):
        scores = transitions[i][:,state]
        weights = np.exp(-(scores-scores.min())/temperature)
        previous = rng.choice(len(offsets),p=weights/weights.sum())
        left,right = controls[i:i+2]
        result[left:right+1] = offsets[previous]*(1-blends[i])+offsets[state]*blends[i]
        state = previous
    return np.clip(result,-clearance,clearance)


def refined_cuts(poly, grid_line, field):
    from scipy.ndimage import gaussian_filter1d
    """Yield field-budgeted multi-scale cuts before falling back to the original grid path."""
    length = grid_line.length
    projection = math.cosh(grid_line.centroid.y/R)
    intervals = int(np.clip(math.ceil(length/(60*projection)),64,1536))
    arc = np.linspace(0,length,intervals+1)
    step = length/intervals
    original = sh.get_coordinates(sh.line_interpolate_point(grid_line,arc))
    original[[0,-1]] = [grid_line.coords[0],grid_line.coords[-1]]
    seed = hashlib.blake2b(original[[0,-1]].astype('<f8').tobytes(),digest_size=8).digest()
    rng = np.random.default_rng(int.from_bytes(seed,'little'))
    def sample_cost(points):
        return field(points[...,::-1])
    def energy(points):
        midpoints = (points[1:]+points[:-1])*.5
        return np.dot(np.linalg.norm(np.diff(points,axis=0),axis=1),sample_cost(midpoints))

    # Smooth grid corners before choosing broad bends. Fade the smoothing at both anchors.
    sigma = min(intervals/32,max(1.,400*projection/step))
    smooth = gaussian_filter1d(original,sigma,axis=0,mode='nearest')
    taper = np.minimum(1,np.minimum(arc,length-arc)/(3*sigma*step))
    path = original+(smooth-original)*taper[:,None]
    tangent = gaussian_filter1d(np.gradient(path,axis=0),sigma,axis=0,mode='nearest')
    normals = np.column_stack((-tangent[:,1],tangent[:,0]))
    normals /= np.maximum(np.linalg.norm(normals,axis=1),1e-12)[:,None]
    clearance = .8*sh.distance(sh.points(path),poly.boundary)
    clearance[[0,-1]] = 0
    n = int(np.clip(round(length/(5200*projection)),4,32))
    control_fraction = (np.arange(1,n)+rng.uniform(-.22,.22,n-1))/n
    controls = np.r_[0,np.rint(control_fraction*intervals).astype(int),intervals]
    broad = bend_offsets(path,normals,arc,controls,clearance,rng,sample_cost)

    # Coherent fine noise with a slowly varying amplitude leaves some stretches quiet.
    spacing = length/n
    strength = np.interp(arc,arc[controls],rng.beta(.7,.9,len(controls)))**2
    noise = np.zeros(len(path))
    for octave in range(5):
        wavelength = spacing*.32/2**octave
        if wavelength < 4*step:
            break
        knots = np.linspace(0,length,1+math.ceil(length/wavelength))
        phase = arc/length*(len(knots)-1)
        index = np.minimum(phase.astype(int),len(knots)-2)
        mix = .5-.5*np.cos(np.pi*(phase-index))
        values = rng.uniform(-1,1,len(knots))
        noise += .60**octave*((1-mix)*values[index]+mix*values[index+1])
    fine = spacing*.063*(.035+strength)*noise*taper
    budget = 1.12*energy(original)
    for broad_scale in (1.,.5,.2,0.):
        macro = path+(broad_scale*broad)[:,None]*normals
        macro_cost = energy(macro)
        for detail_scale in (1.,.4,0.):
            offset = np.clip(broad_scale*broad+detail_scale*fine,-clearance,clearance)
            candidate = path+offset[:,None]*normals
            if energy(candidate) <= min(budget,1.035*macro_cost):
                yield LineString(candidate)


def cut_county(geom, cut, evidence):
    from scipy.interpolate import RegularGridInterpolator
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    a, b, marker = (Point(cut[k]) for k in ('start','end','inside'))
    parts = [p for p in polygons(geom) if p.contains(marker)]
    if len(parts) != 1:
        raise ValueError('归属点须在目标县内部')
    poly = parts[0]
    edge = poly.exterior
    # A UI or grid-estimated click may be slightly off the exterior. Snap within 6% of the county span.
    x0,y0,x1,y1 = poly.bounds
    span = max(x1-x0,y1-y0)
    max_dist = max(edge.distance(a), edge.distance(b))
    if max_dist > span*.06:
        raise ValueError(f'两个端点须靠近同一县的外缘（当前偏差 {max_dist/span*100:.1f}% > 6%）')
    a,b = sorted((nearest_points(edge,p)[0] for p in (a,b)),key=lambda p:p.coords[0])
    if a.distance(b) < 1:
        raise ValueError('需要两个不同的端点')
    coverage = poly.buffer(1e-7)
    sh.prepare(coverage)
    size = 96
    fx,fy = np.linspace(x0,x1,2*size-1),np.linspace(y0,y1,2*size-1)
    evidence_grid = evidence(poly.bounds,*np.meshgrid(fx,fy))
    field = RegularGridInterpolator((fy,fx),evidence_grid,bounds_error=False,fill_value=np.inf)
    xs,ys = fx[::2],fy[::2]
    x,y = np.meshgrid(xs,ys)
    cost = evidence_grid[::2,::2]
    mask = sh.contains_xy(poly,x,y)
    ids = np.arange(size*size).reshape(x.shape)
    src,dst,weights = [],[],[]
    xf, yf = x.flat, y.flat
    for dy,dx in ((0,1),(1,0),(1,1),(1,-1)):
        u = ids[:size-dy, max(0,-dx):min(size,size-dx)]
        v = u+size*dy+dx
        valid = mask.flat[u] & mask.flat[v]
        u,v = u[valid],v[valid]
        if not len(u):
            continue
        segs = sh.linestrings(np.stack((
            np.column_stack((xf[u],yf[u])),
            np.column_stack((xf[v],yf[v]))
        ),axis=1))
        in_poly = sh.covers(coverage, segs)
        u,v = u[in_poly],v[in_poly]
        if not len(u):
            continue
        step = math.hypot(dx*(xs[1]-xs[0]),dy*(ys[1]-ys[0]))
        src.extend(u); dst.extend(v); weights.extend(step*(cost.flat[u]+cost.flat[v])/2)
    def near(p):
        d2 = np.where(mask,(x-p.x)**2+(y-p.y)**2,np.inf).ravel()
        order = np.argsort(d2, kind='stable')
        px, py = p.coords[0]
        for idx in order[:64]:
            if not np.isfinite(d2[idx]):
                break
            if coverage.covers(LineString([(px, py), (float(xf[idx]), float(yf[idx]))])):
                return int(idx)
        return int(order[0])
    start,end = near(a),near(b)
    graph = coo_matrix((weights,(src,dst)),shape=(size**2,size**2)).tocsr()
    dist,parents = dijkstra(graph,directed=False,indices=start,return_predecessors=True)
    if not np.isfinite(dist[end]):
        raise ValueError('可能场无法连接县内两个端点')
    path = [end]
    while path[-1] != start:
        path.append(int(parents[path[-1]]))
    pts = [a.coords[0], *[(x.flat[i],y.flat[i]) for i in reversed(path)], b.coords[0]]
    grid_line = LineString(pts)
    ext_scales = (.01, max(1., span * 1e-3))

    def _extend_and_split(line, ext_len):
        points = sh.get_coordinates(line)
        outward = points[[0,-1]]-points[[1,-2]]
        extensions = points[[0,-1]]+ext_len*outward/np.maximum(np.linalg.norm(outward,axis=1),1e-12)[:,None]
        return polygons(split(poly,LineString(np.vstack((extensions[0],points,extensions[1])))))

    candidates = list(refined_cuts(poly,grid_line,field))
    candidates.append(grid_line)
    last_pieces = 0
    for line in candidates:
        # Permit only endpoint rounding at the exterior, including on polygons with holes.
        if not line.is_simple or not coverage.covers(line):
            continue
        for ext_len in ext_scales:
            pieces = _extend_and_split(line, ext_len)
            last_pieces = max(last_pieces, len(pieces))
            if len(pieces)==2 and all(p.is_valid and p.area>0 for p in pieces):
                if line.distance(marker)<.01:
                    raise ValueError('归属点落在拟定分界线上')
                return next(p for p in pieces if p.contains(marker))

    # Fallback for concave/serrated county borders where chord rounding or grazing touches clip off tiny perimeter slivers.
    sliver_cap = poly.area * .02
    fallback_ext = max(1., span * 2e-3)
    for line in chain((grid_line,), candidates[:-1]):
        if not line.is_simple:
            continue
        pieces = [clean(p) for p in _extend_and_split(line, fallback_ext)]
        pieces = [p for p in pieces if p.is_valid and not p.is_empty and p.area > 0]
        last_pieces = max(last_pieces, len(pieces))
        if len(pieces) < 2:
            continue
        if not any(p.contains(marker) for p in pieces):
            continue
        pieces.sort(key=lambda p: p.area, reverse=True)
        major0, major1 = pieces[0], pieces[1]
        rest = pieces[2:]
        if any(r.area >= sliver_cap for r in rest):
            continue
        side0, side1 = [major0], [major1]
        for r in rest:
            s0 = r.boundary.intersection(major0.boundary).length
            s1 = r.boundary.intersection(major1.boundary).length
            if s0 >= s1:
                side0.append(r)
            else:
                side1.append(r)
        g0, g1 = clean(sh.union_all(side0)), clean(sh.union_all(side1))
        if g0.is_valid and g1.is_valid and g0.area > 0 and g1.area > 0 and (g0.area + g1.area) >= poly.area * .98:
            if line.distance(marker) < .01:
                raise ValueError('归属点落在拟定分界线上')
            if g0.contains(marker) and not g1.contains(marker):
                return g0
            if g1.contains(marker) and not g0.contains(marker):
                return g1
    raise ValueError(f'拟定分界未形成两个闭合区域（分割结果 {last_pieces} 块，请将起止点移离狭长凹角）')


@lru_cache(maxsize=2)
def line_index(path):
    return json.loads(path.read_text('utf-8-sig'))['tiles']


def local_boundary_cost(bounds, x, y):
    """Reconstruct river distance evidence from the current global water field."""
    x0,y0,x1,y1 = bounds
    lines = []
    root = ROOT/'b-Data'/'水系场'
    index, binary = root/'water-lines.json', root/'water-lines.bin'
    if index.exists() and binary.exists():
        with binary.open('rb') as stream:
            for t in line_index(index):
                west,south,east,north = t['mercatorBounds'] if 'mercatorBounds' in t else (
                    *project(t['bounds'][0],t['bounds'][1]), *project(t['bounds'][2],t['bounds'][3]))
                if east<x0 or west>x1 or north<y0 or south>y1: continue
                stream.seek(t['offset']*24)
                data = np.fromfile(stream,dtype='<f4',count=t['count']*6).reshape(-1,6)
                ends = data[:,:4].reshape(-1,2,2)+np.array(t['origin'])
                keep = ((ends[:,:,0].min(1)<=x1)&(ends[:,:,0].max(1)>=x0)&
                        (ends[:,:,1].min(1)<=y1)&(ends[:,:,1].max(1)>=y0))
                if keep.any(): lines.extend(sh.linestrings(ends[keep]))
    if not lines: raise ValueError('该县缺少可用的边界可能场证据')
    points = sh.points(x.ravel(),y.ravel())
    tree=sh.STRtree(lines)
    distances=sh.distance(points,tree.geometries.take(tree.nearest(points))).reshape(x.shape)
    return 1+np.minimum(distances/1000,20)


def poly_to_coords(geom):
    return [list(sh.geometry.mapping(p)['coordinates']) for p in polygons(geom)]


def coords_to_geom(polys_coords):
    built = []
    for coords in polys_coords or []:
        if not coords:
            continue
        built.append(clean(Polygon(coords[0], coords[1:])))
    return clean(sh.union_all(built)) if built else Polygon()


def _raw_coords_bbox(geom_dict):
    coords = geom_dict.get('coordinates')
    if not coords:
        return None
    polys = [coords] if geom_dict['type'] == 'Polygon' else coords
    bounds = []
    for poly in polys:
        for ring in poly:
            if not ring:
                continue
            xs, ys = np.asarray(ring)[:, :2].T
            bounds.append((xs.min(), ys.min(), xs.max(), ys.max()))
    if bounds:
        xs, ys, xe, ye = zip(*bounds)
        return min(xs), min(ys), max(xe), max(ye)


def _world_bounds(bounds):
    west, south, east, north = bounds
    x0, y0 = project(west, south)
    x1, y1 = project(east, north)
    return x0, y0, x1, y1


@dataclass(eq=False, slots=True)
class RegionSource:
    geometry: dict
    name: str | None
    geographic_bounds: tuple[float, float, float, float]
    _bounds: tuple[float, float, float, float] | None = None

    @property
    def bounds(self):
        if self._bounds is None:
            self._bounds = _world_bounds(self.geographic_bounds)
        return self._bounds


@dataclass(slots=True)
class FrozenRegion:
    geom: BaseGeometry
    footprint: BaseGeometry | None = None
    candidate: dict | None = None


class FrontlineWindow:
    """Sampled zero crossings, indexed with a 180 km local ground-distance radius."""

    def __init__(self, coordinates):
        xy = np.asarray(coordinates, dtype=float).reshape((-1, 2))
        self.points = sh.points(xy)
        x, y = xy.T
        self.radius = 180000. * np.cosh(y / R)
        self.tree = sh.STRtree(sh.box(x-self.radius, y-self.radius, x+self.radius, y+self.radius))

    def intersects_bounds(self, bounds):
        return bool(len(self.tree.query(sh.box(*bounds))))

    def near(self, geom):
        ids = self.tree.query(sh.box(*geom.bounds))
        return bool(np.any(sh.dwithin(self.points[ids], geom, self.radius[ids])))


def _mercator_bounds_to_lonlat(bx0, by0, bx1, by1, pad_deg=0.15):
    lon0 = math.degrees(bx0 / R) - pad_deg
    lon1 = math.degrees(bx1 / R) + pad_deg
    lat0 = math.degrees(2.0 * math.atan(math.exp(by0 / R)) - math.pi * 0.5) - pad_deg
    lat1 = math.degrees(2.0 * math.atan(math.exp(by1 / R)) - math.pi * 0.5) + pad_deg
    return lon0, max(-85.05, lat0), lon1, min(85.05, lat1)


def punch_nested_enclaves(geoms):
    """Subtract strictly smaller contained enclave polygons from outer polygons so sibling regions never overlap."""
    geoms = list(geoms)
    if len(geoms) < 2:
        return geoms
    tree = sh.STRtree(geoms)
    areas = [float(g.area) for g in geoms]
    result = []
    for i, gi in enumerate(geoms):
        ai = areas[i]
        if gi.is_empty or ai <= 0:
            result.append(gi)
            continue
        inners = []
        for ji in tree.query(gi):
            j = int(ji)
            if j == i:
                continue
            aj = areas[j]
            if aj <= 0 or aj >= ai * 0.98:
                continue
            gj = geoms[j]
            inter = gi.intersection(gj).area
            if inter >= aj * 0.90:
                inners.append(gj)
        if inners:
            punched = clean(gi.difference(sh.union_all(inners)))
            result.append(punched)
        else:
            result.append(gi)
    return result


class FrozenOccupation:
    """The frozen world-space texture, sampled at the same pixel centres as WebGL."""

    def __init__(self, field):
        self.extent = None
        if field is None:
            return
        west, south, east, north = field['bounds']
        width, height = field['width'], field['height']
        runs = field['runs']
        if (not (0 < width <= 2048 and 0 < height <= 2048 and west < east and south < north)
                or len(runs) % 4):
            raise ValueError('冻结占领图层无效')
        self.bounds = (west, south, east, north)
        self.dx, self.dy = (east - west) / width, (north - south) / height
        self.x = west + (np.arange(width) + .5) * self.dx
        self.y = north - (np.arange(height) + .5) * self.dy
        self.grid = np.zeros((height, width), dtype=np.uint8)
        for i in range(0, len(runs), 4):
            left, right, row, side = runs[i:i+4]
            if not (0 <= left < right <= width and 0 <= row < height and side in (0, 1, 2)):
                raise ValueError('冻结占领图层范围无效')
            self.grid[row, left:right] = side
        rows = np.flatnonzero(self.grid.any(axis=1))
        cols = np.flatnonzero(self.grid.any(axis=0))
        if len(rows):
            self.extent = (west + cols[0]*self.dx, north - (rows[-1]+1)*self.dy,
                           west + (cols[-1]+1)*self.dx, north - rows[0]*self.dy)

    def intersects_bounds(self, bounds):
        if self.extent is None:
            return False
        x0, y0, x1, y1 = bounds
        a, b, c, d = self.extent
        return x0 <= c and x1 >= a and y0 <= d and y1 >= b

    def marks(self, geom, home_side, whole=False):
        if geom.is_empty or not self.intersects_bounds(geom.bounds):
            return False
        x0, y0, x1, y1 = geom.bounds
        west, south, east, north = self.bounds
        if whole and (x0 < west or y0 < south or x1 > east or y1 > north):
            return False
        cols = np.searchsorted(self.x, [x0, x1])
        rows = np.searchsorted(-self.y, [-y1, -y0])
        left, right = cols
        top, bottom = rows
        opponent = 2 - home_side
        any_inside = False
        sh.prepare(geom)
        for start in range(top, bottom, 64):
            end = min(start + 64, bottom)
            span = self.grid[start:end, left:right]
            if whole:
                inside = sh.contains_xy(geom, self.x[None, left:right], self.y[start:end, None])
                if np.any(inside & (span != opponent)):
                    return False
                any_inside |= bool(inside.any())
            else:
                iy, ix = np.nonzero(span == opponent)
                if np.any(sh.contains_xy(geom, self.x[ix+left], self.y[iy+start])):
                    return True
        if any_inside or not whole:
            return any_inside
        # A subpixel footprint painted by the renderer uses its bounding-box centre.
        x = math.floor(((x0 + x1) * .5 - west) / self.dx)
        y = math.floor((north - (y0 + y1) * .5) / self.dy)
        height, width = self.grid.shape
        return bool(0 <= x < width and 0 <= y < height and self.grid[y, x] == opponent)


class Arbitration:
    def __init__(self, initial, origin):
        self.origin = origin
        self.mode = initial.get('mode') or 'terminal'
        raw_factions = initial.get('factions')
        if raw_factions and raw_factions.get('red') and raw_factions.get('blue'):
            self.factions = {'red': list(raw_factions['red']), 'blue': list(raw_factions['blue'])}
        else:
            pair = initial['pair']
            self.factions = {'red': [pair[0]], 'blue': [pair[1]]}
        self.pair = [self.factions['red'][0], self.factions['blue'][0]]
        self.time = initial['time']
        self.occupation = FrozenOccupation(initial.get('occupation'))
        self.subject = initial.get('subject')
        self.targeted = bool(initial.get('exitReason')) or self.mode == 'switch'
        self.source_indexes = {}
        self.fitted_regions = {}
        self.county_catalogs = {}
        self.from_side = initial.get('fromSide')
        self.to_side = initial.get('toSide')
        self.frontline = FrontlineWindow(initial['frontline']) if 'frontline' in initial else None
        if self.mode == 'switch':
            if self.from_side not in ('red', 'blue') or not self.subject or self.subject not in self.factions[self.from_side]:
                raise ValueError('阵营转换必须指定有效的参战国及其所属阵营')
            if len(self.factions[self.from_side]) < 2:
                raise ValueError('该阵营仅剩 1 个国家，不允许转换阵营，只能使用停战仲裁/投降')

        raw_codes = initial.get('codes')
        if isinstance(raw_codes, dict):
            self.codes = {str(k): str(v) for k, v in raw_codes.items() if v}
        else:
            self.codes = {}
            for idx, cid in enumerate(self.pair):
                if isinstance(raw_codes, list) and idx < len(raw_codes) and raw_codes[idx]:
                    self.codes[cid] = str(raw_codes[idx])

        self.country_side = {}
        for cid in self.factions['red']:
            self.country_side[cid] = 0
        for cid in self.factions['blue']:
            self.country_side[cid] = 1
        self.all_countries = list(self.factions['red']) + list(self.factions['blue'])

        self.base_borders = initial.get('baseBorders') or {}
        base_borders = self.base_borders
        self.countries_by_id = {}
        self.country_parts = {}
        self.country_indices = {}
        self.contact_parts = {}
        self.home_coords = {}
        for cid in self.all_countries:
            if cid in base_borders and base_borders[cid]:
                country = _country_from_polys([Polygon(rings[0], rings[1:]) for rings in base_borders[cid]]) \
                    if self.frontline is not None else coords_to_geom(base_borders[cid])
            else:
                iso = self.codes.get(cid)
                if not iso:
                    raise ValueError(f'缺少国家 {cid} 的行政区代码')
                fp = self.get('/_engine/regions/footprint/' + iso)
                country = _country_from_polys([Polygon(fp['rings'][c['first']], fp['rings'][c['first']+1:c['first']+c['count']]) for c in fp['components']])
            sh.prepare(country)
            self.countries_by_id[cid] = country
            index = self.country_indices[cid] = _build_country_index(country)
            self.country_parts[cid] = index[0] if index else []
            self.home_coords[cid] = poly_to_coords(country)

        self.catalog = []
        self.catalog_parcels = {}
        self.raw_features_cache = {}
        self.opposing_borders = {0: {}, 1: {}}
        self.opposing_border_trees = {0: {}, 1: {}}

        load_cids = [self.subject] if (self.targeted and not base_borders and self.subject) else self.all_countries
        codes = dict.fromkeys(self.codes.get(cid) for cid in load_cids)
        if base_borders:
            codes.update(dict.fromkeys((initial.get('territoryCodes') or {}).values()))
        self.source_isos = [iso for iso in codes if iso]
        candidate_codes = set(initial.get('candidateCodes', self.source_isos))
        if self.frontline is not None and not len(self.frontline.points) and self.occupation.extent is None:
            candidate_codes.clear()

        # Compute international frontier using STRtree over polygon parts so distant Arctic/oceanic islands are skipped.
        switch_side = self.country_side.get(self.subject) if (self.mode == 'switch' and self.subject) else None
        sides_to_scan = (switch_side,) if switch_side in (0, 1) else (0, 1)
        for s in sides_to_scan if self.frontline is None else ():
            opp_ids = self.factions['blue' if s == 0 else 'red']
            src_ids = [self.subject] if (self.mode == 'switch' and self.subject and s == switch_side) else (self.factions['red'] if s == 0 else self.factions['blue'])
            src_parts = [p for c in src_ids for p in self.country_parts.get(c, [])]
            if not src_parts:
                continue
            for opp_id in opp_ids:
                opp_country = self.countries_by_id.get(opp_id)
                opp_idx = self.country_indices.get(opp_id)
                if not opp_idx or opp_country is None or opp_country.is_empty:
                    continue
                ox0, oy0, ox1, oy1 = opp_country.bounds
                opp_parts, opp_tree = opp_idx
                pieces = []
                for sp in src_parts:
                    sx0, sy0, sx1, sy1 = sp.bounds
                    if sx1 + 150.0 < ox0 or sx0 - 150.0 > ox1 or sy1 + 150.0 < oy0 or sy0 - 150.0 > oy1:
                        continue
                    hits = opp_tree.query(sh.box(sx0 - 150.0, sy0 - 150.0, sx1 + 150.0, sy1 + 150.0))
                    if not len(hits):
                        continue
                    sb = sp.boundary
                    for hi in hits:
                        op = opp_parts[int(hi)]
                        inter_p = sb.intersection(op.boundary)
                        if not inter_p.is_empty:
                            pieces.append(inter_p)
                if not pieces:
                    continue
                inter = pieces[0] if len(pieces) == 1 else sh.union_all(pieces)
                segs = list(sh.get_parts(inter))
                if segs:
                    # Break long LineStrings into individual segment parts for O(log N) dwithin queries
                    seg_lines = []
                    for g in segs:
                        if g.geom_type == 'LineString':
                            coords = list(g.coords)
                            if len(coords) > 64:
                                for j in range(0, len(coords) - 1, 32):
                                    seg_lines.append(sh.LineString(coords[j:min(len(coords), j + 33)]))
                            else:
                                seg_lines.append(g)
                    if seg_lines:
                        self.opposing_border_trees[s][opp_id] = (seg_lines, sh.STRtree(seg_lines), inter.bounds)
                sh.prepare(inter)
                self.opposing_borders[s][opp_id] = inter

        self.recipients = (
            list(self.factions['blue' if self.from_side == 'red' else 'red'])
            if self.mode == 'switch'
            else []
        )
        for owner in self.all_countries:
            if initial.get('statusQuoOnly') or (self.targeted and owner != self.subject):
                continue
            country = self.countries_by_id[owner]
            if country.is_empty or self.frontline is not None and not self._local_bounds(country.bounds):
                continue
            for iso in self._owner_sources(owner):
                if iso not in candidate_codes:
                    continue
                level = 1 if self._fetch_region_features(iso, 1) else 2
                for feature in self._raw_features(iso, level, country.bounds):
                    if self.frontline is not None and not self._local_bounds(feature.bounds):
                        continue
                    geom = self._fitted_region(owner, feature).geom
                    if geom.area > 1 and self._local_geometry(geom, self.country_side[owner]):
                        row = self._candidate(owner, level, feature, geom, iso)
                        self.catalog.append(row)
                        self.catalog_parcels[owner, iso, level, geom] = (row, feature)

    def _local_bounds(self, bounds):
        return self.frontline.intersects_bounds(bounds) or self.occupation.intersects_bounds(bounds)

    def _local_geometry(self, geom, side=None):
        if self.frontline is None or self.frontline.near(geom):
            return True
        if side is not None:
            return self.occupation.marks(geom, side)
        return self.occupation.marks(geom, 0) or self.occupation.marks(geom, 1)

    def _fetch_region_features(self, iso, level):
        ck = (iso, level)
        if ck not in self.raw_features_cache:
            try:
                self.raw_features_cache[ck] = self.get(f'/_engine/regions/polygons/{iso}/{level}')['features']
            except HTTPError as err:
                if err.code == 404:
                    self.raw_features_cache[ck] = []
                else:
                    raise
        return self.raw_features_cache[ck]

    def _tag_borders(self, candidate, geom):
        owner_side = self.country_side[candidate['from']]
        if self.frontline is not None:
            opponents = self.factions['blue' if owner_side == 0 else 'red']
            recipients = []
            x0, y0, x1, y1 = geom.bounds
            bounds = (x0-1550., y0-1550., x1+1550., y1+1550.)
            box = sh.box(*bounds)
            for opp in opponents:
                if not self.country_indices[opp]:
                    continue
                parts, tree = self.country_indices[opp]
                for idx in tree.query(box):
                    key = (opp, int(idx))
                    if key not in self.contact_parts:
                        self.contact_parts[key] = sh.simplify(parts[idx], 50., preserve_topology=True)
                    local = sh.clip_by_rect(self.contact_parts[key], *bounds)
                    if sh.dwithin(local, geom, 1450.) or (sh.dwithin(local, geom, 1550.) and sh.dwithin(parts[idx], geom, 1500.)):
                        recipients.append(opp)
                        break
            candidate['bordersRecipients'] = recipients
            candidate['bordersRecipient'] = bool(recipients)
            return
        gx0, gy0, gx1, gy1 = geom.bounds
        hit_recipients = []
        tree_map = getattr(self, 'opposing_border_trees', {}).get(owner_side, {})
        for opp_id, frontier in self.opposing_borders[owner_side].items():
            if frontier.is_empty:
                continue
            fx0, fy0, fx1, fy1 = frontier.bounds
            if gx1+1500.0 < fx0 or gx0-1500.0 > fx1 or gy1+1500.0 < fy0 or gy0-1500.0 > fy1:
                continue
            t_entry = tree_map.get(opp_id)
            if t_entry is not None:
                seg_lines, seg_tree, _ = t_entry
                hits = seg_tree.query(sh.box(gx0 - 1500.0, gy0 - 1500.0, gx1 + 1500.0, gy1 + 1500.0))
                if any(sh.dwithin(seg_lines[int(hi)], geom, 1500.0) for hi in hits):
                    hit_recipients.append(opp_id)
            elif frontier.intersects(geom) or sh.dwithin(frontier, geom, 1500.0):
                hit_recipients.append(opp_id)
        candidate['bordersRecipients'] = hit_recipients
        candidate['bordersRecipient'] = bool(hit_recipients)

    def _owner_sources(self, owner):
        return self.source_isos if self.base_borders else [self.codes[owner]]

    def _raw_features(self, iso, level, bounds, pad=0.15):
        key = (iso, level)
        if key not in self.source_indexes:
            boxes, features = [], []
            for feature in self._fetch_region_features(iso, level):
                geometry = feature.get('geometry')
                bbox = _raw_coords_bbox(geometry) if geometry else None
                if bbox:
                    boxes.append(sh.box(*bbox))
                    name = (feature.get('properties') or {}).get('name')
                    features.append(RegionSource(geometry, name, bbox))
            self.source_indexes[key] = sh.STRtree(boxes), features
        tree, features = self.source_indexes[key]
        window = sh.box(*_mercator_bounds_to_lonlat(*bounds, pad_deg=pad))
        return (features[i] for i in tree.query(window))

    @staticmethod
    def _fit_feature(feature, boundary, index, local=False):
        geom = sh.transform(shape(feature.geometry), project, interleaved=False)
        geom = geom if geom.is_valid else clean(geom)
        return fit_to_country(geom, boundary, boundary.boundary if index is None else None, index, local)

    def _fitted_region(self, owner, feature):
        # Every draft owns a fixed set of national boundaries. A source can
        # be fitted differently to each owner after a past territorial change.
        key = owner, feature
        if key not in self.fitted_regions:
            if len(self.fitted_regions) >= 512:
                self.fitted_regions.pop(next(iter(self.fitted_regions)))
            geom = self._fit_feature(feature, self.countries_by_id[owner],
                                     self.country_indices[owner], self.frontline is not None)
            self.fitted_regions[key] = FrozenRegion(geom)
        return self.fitted_regions[key]

    def _candidate(self, owner, level, feature, geom, source=None):
        row = {
            'from': owner, 'level': level, 'name': feature.name or ('省' if level == 1 else '县'),
            'point': list(geom.representative_point().coords[0]), 'bounds': list(geom.bounds), 'area': geom.area,
            'occupied': self.occupation.marks(geom, self.country_side[owner], whole=level == 2)
        }
        if source:
            row['sourceCountry'] = source
        self._tag_borders(row, geom)
        return row

    @staticmethod
    def _covered(point, entries):
        # Survey rounding can leave a narrow gap along the coast. The caller
        # has independently checked that the point lies on sovereign land.
        tolerance = survey_tolerance(point.y, point.y)
        nearest = None
        best = None
        for item in entries:
            geom = item[1]
            distance = geom.distance(point)
            if distance > tolerance:
                continue
            key = (distance, geom.area, item[0], geom.bounds)
            if best is None or key < best or (key == best and geom.normalize().wkb < nearest[1].normalize().wkb):
                nearest, best = item, key
        return nearest

    def _owners_at(self, point):
        for owner in self.all_countries:
            if (not self.targeted or owner == self.subject) and self.countries_by_id[owner].covers(point):
                yield owner

    def _province_at(self, point, owner):
        found = []
        for iso in self._owner_sources(owner):
            level = 1 if self._fetch_region_features(iso, 1) else 2
            for feature in self._raw_features(iso, level, point.bounds, pad=0.0001):
                geom = self._fitted_region(owner, feature).geom
                if geom.area > 1:
                    found.append((feature.name or '省', geom, iso, level, feature))
        nearest = self._covered(point, found)
        if nearest is None:
            return None
        _, _, iso, level, feature = nearest
        fitted = self._fitted_region(owner, feature)
        geom = self._without_enclaves(owner, iso, level, feature, fitted)
        if fitted.candidate is None:
            fitted.candidate = self._candidate(owner, level, feature, geom, iso)
        return dict(fitted.candidate), geom, iso, feature

    def _without_enclaves(self, owner, iso, level, feature, fitted):
        # A native outer cycle can still contain a separately registered enclave.
        if fitted.footprint is None:
            geom = fitted.geom
            west, south, east, north = geom.bounds
            inner = []
            for other in self._raw_features(iso, level, geom.bounds, pad=0):
                if other is feature:
                    continue
                a, b, c, d = other.bounds
                if c < west or a > east or d < south or b > north:
                    continue
                g = self._fitted_region(owner, other).geom
                if 1 < g.area < geom.area * .98 and geom.intersection(g).area >= g.area * .90:
                    inner.append(g)
            fitted.footprint = clean(geom.difference(sh.union_all(inner))) if inner else geom
        return fitted.footprint

    def _counties(self, province):
        row, boundary, iso, source = province
        owner = row['from']
        key = owner, source
        if key in self.county_catalogs:
            return self.county_catalogs[key]
        index = _build_country_index(boundary)
        found = []
        for src in dict.fromkeys([iso, *self._owner_sources(owner)]):
            for feature in self._raw_features(src, 2, boundary.bounds):
                geom = self._fit_feature(feature, boundary, index)
                if geom.area > 1:
                    found.append((feature, geom))
        geoms = punch_nested_enclaves([g for _, g in found])
        entries = [(feature, geom) for (feature, _), geom in zip(found, geoms) if geom.area > 1]
        # Compute occupation and frontier metadata only for returned candidates.
        result = (entries, sh.STRtree([geom for _, geom in entries]), {})
        if len(self.county_catalogs) >= 12:
            self.county_catalogs.pop(next(iter(self.county_catalogs)))
        self.county_catalogs[key] = result
        return result

    def _county_candidate(self, owner, feature, geom, rows):
        if feature not in rows:
            rows[feature] = self._candidate(owner, 2, feature, geom)
        return dict(rows[feature])

    @staticmethod
    def _selection_point(selection):
        if (not isinstance(selection, dict) or selection.get('level') not in (1, 2)
                or not isinstance(selection.get('point'), list) or len(selection['point']) != 2
                or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in selection['point'])):
            raise ValueError('选区需要 EPSG:3857 世界坐标和行政层级（1 或 2）')
        x, y = selection['point']
        half_world = math.pi * R
        if not -half_world <= x <= half_world:
            x = (x + half_world) % (2 * half_world) - half_world
        return sh.Point(x, y)

    def _select(self, selection):
        point = self._selection_point(selection)
        for owner in self._owners_at(point):
            province = self._province_at(point, owner)
            if province is None:
                continue
            if selection['level'] == 1 and province[0]['level'] == 1:
                return province[:2]
            entries, tree, rows = self._counties(province)
            hits = tree.query(point, predicate='dwithin', distance=survey_tolerance(point.y, point.y))
            nearby = [(f.name or '', geom, f) for f, geom in (entries[i] for i in hits)]
            county = self._covered(point, nearby)
            if county is not None:
                _, geom, feature = county
                return self._county_candidate(owner, feature, geom, rows), geom
        return None

    @staticmethod
    def _award_layers(claims):
        by_owner = {}
        for claim, geom in claims:
            by_owner.setdefault(claim['from'], []).append((claim['to'], geom))
        return {owner: (rows, sh.STRtree([g for _, g in rows])) for owner, rows in by_owner.items()}

    @staticmethod
    def _awards_in(geom, layer):
        if layer is None:
            return []
        rows, tree = layer
        by_recipient = {}
        for i in tree.query(geom, predicate='intersects'):
            recipient, award = rows[i]
            area = geom.intersection(award).area
            if area > 1:
                by_recipient[recipient] = by_recipient.get(recipient, 0) + area
        return [{'to': recipient, 'area': area}
                for recipient, area in sorted(by_recipient.items(), key=lambda item: (-item[1], item[0]))]

    def province_review(self, preview):
        claims = self._current_claims({'currentClaims': preview['claims']})
        if preview.get('annex'):
            annex = preview['annex']
            claims.append((annex, self.countries_by_id[annex['from']]))
        layers = self._award_layers(claims)
        if not layers:
            return self.catalog
        candidates = dict(self.catalog_parcels)
        # Explicit selections can cross the initial shortlist. Read only the
        # administrative faces in the extent of an actual award.
        for claim, award in (() if preview.get('annex') else claims):
            owner = claim['from']
            for iso in self._owner_sources(owner):
                level = 1 if self._fetch_region_features(iso, 1) else 2
                for feature in self._raw_features(iso, level, award.bounds, pad=0):
                    geom = self._fitted_region(owner, feature).geom
                    key = (owner, iso, level, geom)
                    if key not in candidates and geom.area > 1 and sh.relate_pattern(geom, award, 'T********'):
                        candidates[key] = (self._candidate(owner, level, feature, geom, iso), feature)
        rows = []
        for key, (row, feature) in candidates.items():
            owner, iso, level, geom = key
            layer = layers.get(owner)
            awards = self._awards_in(geom, layer)
            if awards and not preview.get('annex'):
                footprint = self._without_enclaves(owner, iso, level, feature, self._fitted_region(owner, feature))
                if footprint is not geom:
                    awards = self._awards_in(footprint, layer)
                    if awards:
                        row = {**row, 'area': footprint.area, 'bounds': list(footprint.bounds),
                               'point': list(footprint.representative_point().coords[0])}
            if awards:
                rows.append({**row, 'awards': awards})
            elif key in self.catalog_parcels:
                rows.append(row)
        return rows

    def hit_region(self, cmd):
        selected = self._select(cmd)
        if selected is None:
            return {}
        row, geom = selected
        point = self._selection_point(cmd)
        claims = self._current_claims(cmd)
        awards = self._awards_in(geom, self._award_layers(claims).get(row['from']))
        if awards:
            row['awards'] = awards
        for claim, awarded in claims:
            if claim['from'] == row['from'] and awarded.covers(point):
                row['to'] = claim['to']
                if claim.get('cut') and row['level'] == 2:
                    row['cut'] = claim['cut']
                break
        return row

    def load_counties(self, selection, claims=()):
        if not isinstance(selection, dict) or selection.get('level') != 1:
            raise ValueError('请用省内世界坐标和层级 1 查询县区')
        point = self._selection_point(selection)
        for owner in self._owners_at(point):
            province = self._province_at(point, owner)
            if province is not None and province[0]['level'] == 1:
                entries, _, rows = self._counties(province)
                boundary = province[1]
                layer = self._award_layers(claims).get(owner)
                counties = []
                for feature, geom in entries:
                    row = self._county_candidate(owner, feature, geom, rows)
                    awards = self._awards_in(geom, layer)
                    counties.append({**row, 'awards': awards} if awards else row)
                awards = self._awards_in(boundary, layer)
                return {'province': {**province[0], 'awards': awards}, 'counties': counties}
        raise ValueError('此处没有省级行政区')

    def get(self,path):
        with urlopen(self.origin+path,timeout=120) as res:
            return json.load(res)

    def evidence(self,bounds,x,y):
        return local_boundary_cost(bounds,x,y)

    def _current_claims(self, cmd):
        # Only the host sets currentClaims, from the checked draft revision.
        return [(claim, coords_to_geom(claim['geometry'])) for claim in cmd.get('currentClaims', [])]

    @staticmethod
    def _with_geometry(claim, geom):
        point = claim['point']
        if not geom.covers(sh.Point(point)):
            point = list(geom.representative_point().coords[0])
        return {**claim, 'point': point, 'geometry': poly_to_coords(geom)}

    def _edit_parcel(self, claims, edit, remove=False, scope=None, preserve_counties=False):
        selected = self._select(edit)
        if selected is None:
            raise ValueError('此处没有可割让的行政区')
        row, geom = selected
        owner, level = row['from'], row['level']
        if scope is not None:
            if owner != scope[0]['from'] or not scope[1].covers(self._selection_point(edit)):
                raise ValueError('县区必须位于选中的省内')
            geom = clean(geom.intersection(scope[1]))
        extent = geom
        cut = edit.get('cut')
        only_cut = edit.get('removeCut')
        if cut or only_cut:
            if level != 2:
                raise ValueError('只能分割县')
        if cut:
            current = [awarded for claim, awarded in claims if claim['from'] == owner
                       and claim.get('cut') == cut and sh.relate_pattern(awarded, geom, 'T********')]
            if current:
                geom = clean(geom.intersection(sh.union_all(current)))
                extent = geom
            else:
                geom = cut_county(geom, cut, self.evidence)
        recipient = edit.get('to')
        if not remove and not recipient:
            opponents = self.factions['blue' if self.country_side[owner] == 0 else 'red']
            recipient = (row['bordersRecipients'] or opponents)[0]
        if not remove and (recipient not in self.country_side or recipient == owner):
            raise ValueError('接收国必须是其他参战国')
        if geom.is_empty or geom.area <= 1:
            raise ValueError('选区内没有剩余可割让土地')
        if remove:
            extent = geom
        if preserve_counties:
            fine = [g for c, g in claims if c['from'] == owner and c['level'] == 2 and g.intersects(geom)]
            if fine:
                geom = clean(geom.difference(sh.union_all(fine)))
        result = []
        for claim, awarded in claims:
            if (claim['from'] != owner or only_cut and not claim.get('cut')
                    or not sh.relate_pattern(awarded, extent, 'T********')):
                result.append((claim, awarded))
                continue
            if preserve_counties and claim['level'] == 2:
                result.append((claim, awarded))
                continue
            remainder = clean(awarded.difference(extent))
            if remainder.area > 1:
                result.append((self._with_geometry(claim, remainder), remainder))
        if not remove and geom.area > 1:
            entry = {'from': owner, 'to': recipient, 'level': level, 'name': row['name'],
                     'point': row['point']}
            if cut:
                entry['cut'] = cut
            result.append((self._with_geometry(entry, geom), geom))
        return result

    def _edit_draft(self, cmd):
        edits = cmd.get('edits')
        if edits is None:
            return self._current_claims(cmd) if cmd.get('editParcel') or cmd['action'] == 'fill_enclaves' else []
        scope = self._select(cmd['province']) if 'province' in cmd else None
        if 'province' in cmd and (scope is None or scope[0]['level'] != 1):
            raise ValueError('此处没有可编辑的省区')
        mode = cmd.get('editMode', 'add')
        if mode not in ('replace', 'replace_province', 'add', 'remove'):
            raise ValueError('无效的草案编辑模式')
        result = self._current_claims(cmd)
        if mode == 'replace':
            result = [(c, g) for c, g in result if c['level'] == 2]
        elif mode == 'replace_province':
            if scope is None:
                raise ValueError('须先指定省区')
            remainder = []
            for c, g in result:
                if c['from'] == scope[0]['from'] and sh.relate_pattern(g, scope[1], 'T********'):
                    g = clean(g.difference(scope[1]))
                    if g.area <= 1:
                        continue
                    c = self._with_geometry(c, g)
                remainder.append((c, g))
            result = remainder
        for edit in edits:
            result = self._edit_parcel(result, edit, remove=mode == 'remove', scope=scope,
                                       preserve_counties=mode == 'replace')
        return result

    def _fill_enclaves(self, claims, recipient):
        result = list(claims)
        for owner in dict.fromkeys(c['from'] for c, _ in claims):
            outgoing = [(c, g) for c, g in claims if c['from'] == owner]
            to = recipient or outgoing[0][0]['to']
            if to not in self.country_side or to == owner:
                raise ValueError('接收国必须是其他参战国')
            ceded = sh.union_all([g for _, g in outgoing])
            recipient_extent = sh.union_all([self.countries_by_id[to], ceded]).buffer(800)
            parts = sorted(polygons(clean(self.countries_by_id[owner].difference(ceded))),
                           key=lambda geom: geom.area, reverse=True)
            for geom in parts[1:]:
                if geom.area < parts[0].area * .25 and recipient_extent.covers(geom.exterior):
                    result.append(({'from': owner, 'to': to, 'level': 2, 'name': '飞地',
                                    'point': list(geom.representative_point().coords[0]),
                                    'geometry': poly_to_coords(geom)}, geom))
        return result

    def preview(self,cmd):
        out_regions = {cid: [] for cid in self.all_countries}
        in_regions = {cid: [] for cid in self.all_countries}
        claims = []
        shapes, county_marks, award_marks, cut_marks = {}, [], [], []
        annex = None
        if cmd['action']=='annex':
            a, b = cmd.get('from'), cmd.get('to')
            if a not in self.country_side or b not in self.country_side or self.country_side[a] == self.country_side[b]:
                raise ValueError('吞并须指定不同阵营的参战国')
            if self.targeted and a != self.subject:
                raise ValueError('阵营转换模式仅可对当前转换国执行整国吞并')
            g_a = self.countries_by_id[a]
            out_regions[a].append(g_a)
            in_regions[b].append(g_a)
            annex = {'from': a, 'to': b}
            shapes[a] = display_rings(g_a)
        else:
            requested = self._edit_draft(cmd)
            if cmd.get('editParcel'):
                edit = cmd['editParcel']
                requested = self._edit_parcel(requested, edit, remove=bool(edit.get('remove')))
            if cmd['action'] == 'fill_enclaves':
                requested = self._fill_enclaves(requested, cmd.get('to'))
            ceded_by_owner = {}
            for claim, geom in requested:
                ceded_by_owner.setdefault(claim['from'], {}).setdefault(claim['to'], []).append(geom)
            for owner, rec_map in ceded_by_owner.items():
                for rec, islets in _attach_coastal_islets(self.countries_by_id[owner], rec_map).items():
                    for p in islets:
                        requested.append(({'from': owner, 'to': rec, 'level': 2, 'name': '沿岸岛屿',
                                           'point': list(p.representative_point().coords[0]),
                                           'geometry': poly_to_coords(p)}, p))
            award_geoms = []
            cut_lines, cut_outlines = [], []
            for claim, geom in requested:
                owner, recipient = claim['from'], claim['to']
                out_regions[owner].append(geom)
                in_regions[recipient].append(geom)
                claims.append(claim)
                award_geoms.append(geom)
                if claim.get('cut'):
                    source = self._select(claim)
                    if source:
                        whole = source[1]
                        seam = geom.boundary.intersection(whole.difference(geom).boundary)
                        cut_lines.extend(display_lines(sh.line_merge(seam)))
                        cut_outlines.extend(display_rings(whole))
            if award_geoms:
                shapes['awards'] = [ring for geom in award_geoms for ring in display_rings(geom)]
                award_marks.append(dict(shape='awards', kind='award'))
            if cut_outlines:
                shapes['cutOutlines'] = cut_outlines
                county_marks.append(dict(shape='cutOutlines', kind='county'))
            if cut_lines:
                shapes['cutlines'] = cut_lines
                cut_marks.append(dict(shape='cutlines', kind='line'))

        country_borders = {}
        side_polys = [[], []]
        for cid in self.all_countries:
            s = self.country_side[cid]
            if not out_regions[cid] and not in_regions[cid]:
                coords = self.home_coords[cid]
            else:
                sub = sh.union_all(out_regions[cid]) if out_regions[cid] else Polygon()
                add = sh.union_all(in_regions[cid]) if in_regions[cid] else Polygon()
                kept = []
                home_parts = self.country_parts[cid]
                if sub.is_empty:
                    kept.extend(home_parts)
                else:
                    sx0, sy0, sx1, sy1 = sub.bounds
                    sh.prepare(sub)
                    for p in home_parts:
                        px0, py0, px1, py1 = p.bounds
                        if px1 < sx0 or px0 > sx1 or py1 < sy0 or py0 > sy1 or not sh.intersects(p, sub):
                            kept.append(p)
                        else:
                            diff = clean(p.difference(sub))
                            if not diff.is_empty:
                                kept.extend(polygons(diff))
                add_polys = polygons(add) if not add.is_empty else []
                updated = _dissolve_touching(kept, add_polys)
                coords = poly_to_coords(updated)
            country_borders[cid] = coords
            side_polys[s].extend(coords)

        result = dict(
            time=self.time,
            pair=self.pair,
            factions=self.factions,
            **({'subject': self.subject} if self.subject else {}),
            claims=claims,
            borders=side_polys,
            countryBorders=country_borders,
            **({'annex': annex} if annex else {})
        )
        post_hold = 0.0 if self.mode == 'switch' else 1.8
        if claims and cut_marks:
            result['sequence'] = dict(duration=8 + post_hold, ratify=6, shapes=shapes, steps=[
                dict(at=0,title='停火褪白',text='停火线冻结，让地国色褪白，镜头切向争议分界。',marks=[]),
                dict(at=1.0,title='争议核定',text='标示拟移交省县与分县切割范围。',marks=county_marks+award_marks),
                dict(at=2.8,title='沿场画界',text='依边界可能场渐进重绘争议县内新分界。',marks=county_marks+award_marks+cut_marks),
                dict(at=6.0,title='新界生效',text='新国界定型，转换方与接收方复色衔接。',marks=cut_marks)])
        elif claims:
            result['sequence'] = dict(duration=6 + post_hold, ratify=4.2, shapes=shapes, steps=[
                dict(at=0,title='停火褪白',text='停火线冻结，让地国色褪白，镜头切向拟割让区。',marks=[]),
                dict(at=1.0,title='割地核定',text='标示拟移交省县并闪烁转为接收方控制区。',marks=county_marks+award_marks),
                dict(at=4.2,title='新界生效',text='新国界定型生效，阵营与控制区平滑复色。',marks=award_marks)])
        elif annex:
            a, b = annex['from'], annex['to']
            dur_base = 2.0 if self.mode == 'switch' else 5.0
            ratify = 1.4 if self.mode == 'switch' else 3.2
            annex_marks = [dict(shape=a, kind='award')] if a in shapes else []
            result['sequence'] = dict(duration=dur_base + post_hold, ratify=ratify, shapes=shapes, steps=[
                dict(at=0,title='停火褪白',text=f'{a} 全境停火，准备并入 {b} 版图。',marks=[]),
                dict(at=0.9,title='全境并入',text=f'{a} 全境并入 {b}，原国界转为省界。',marks=annex_marks),
                dict(at=ratify,title='版图统一',text=f'{b} 完成对 {a} 全境整合。',marks=annex_marks)])
        else:
            flash_id = self.subject if self.targeted and self.subject else self.pair[0]
            if flash_id not in shapes and flash_id in self.country_side:
                shapes[flash_id] = display_rings(self.countries_by_id[flash_id])
            flash_marks = [dict(shape=flash_id, kind='proposal')] if flash_id in shapes else []
            result['sequence'] = dict(duration=2 + post_hold, ratify=1.4, shapes=shapes, steps=[
                dict(at=0,title='闪烁定型',text='目标国家闪烁褪白准备阵营变更。',marks=flash_marks),
                dict(at=1.4,title='换边复色',text='平滑染为新阵营或常态政区颜色。',marks=flash_marks)])
        return result


def fetch_json(origin, path):
    with urlopen(origin + path, timeout=120) as res:
        return json.load(res)


def load_country_geom(origin, cid, code, base_borders=None):
    base_borders = base_borders or {}
    if cid in base_borders and base_borders[cid]:
        g = coords_to_geom(base_borders[cid])
    else:
        if not code:
            raise ValueError(f'缺少国家 {cid} 的行政区代码')
        fp = fetch_json(origin, '/_engine/regions/footprint/' + code)
        g = _country_from_polys([Polygon(fp['rings'][c['first']], fp['rings'][c['first']+1:c['first']+c['count']]) for c in fp['components']])
    sh.prepare(g)
    return g


def load_country_regions(origin, country_geom, code, levels=(1, 2), points=()):
    if country_geom.is_empty or not code:
        return []
    cx0, cy0, cx1, cy1 = country_geom.bounds
    country_index = _build_country_index(country_geom)
    if points:
        xs, ys = np.asarray(points).T
    for level in levels:
        try:
            features = fetch_json(origin, f'/_engine/regions/polygons/{code}/{level}')['features']
        except HTTPError as err:
            if err.code != 404:
                raise
            continue
        out = []
        for f in features:
            geom = f.get('geometry')
            if not geom:
                continue
            if points:
                bounds = _raw_coords_bbox(geom)
                if bounds is None:
                    continue
                west, south, east, north = _world_bounds(bounds)
                # fit_to_country never snaps beyond its clipped survey window.
                pad = 2 * survey_tolerance(south, north)
                if not np.any((west-pad <= xs) & (xs <= east+pad) &
                              (south-pad <= ys) & (ys <= north+pad)):
                    continue
            g_raw = sh.transform(shape(geom), project, interleaved=False)
            g_proj = g_raw if g_raw.is_valid else clean(g_raw)
            if g_proj.is_empty:
                continue
            bx0, by0, bx1, by1 = g_proj.bounds
            if bx1 < cx0 or bx0 > cx1 or by1 < cy0 or by0 > cy1:
                continue
            fitted = fit_to_country(g_proj, country_geom, None, country_index)
            if fitted.is_empty or fitted.area <= max(1.0, g_proj.area * 1e-4):
                continue
            pt = fitted.representative_point().coords[0]
            out.append({
                'level': level,
                'name': (f.get('properties') or {}).get('name') or ('省' if level == 1 else '县'),
                'geom': fitted,
                'centroid': [float(pt[0]), float(pt[1])],
                'area': float(fitted.area)
            })
        if out:
            return out
    return []


def handle_political_event(cmd, origin):
    action = cmd.get('action')
    base_borders = cmd.get('baseBorders') or {}
    codes = cmd.get('codes') or {}

    if action == 'list_provinces':
        cid = cmd.get('country')
        code = cmd.get('code') or codes.get(cid)
        if not cid:
            raise ValueError('缺少目标国家 country')
        geom = load_country_geom(origin, cid, code, base_borders)
        regs = load_country_regions(origin, geom, code)
        return {
            'country': cid,
            'provinces': [{'name': r['name'], 'level': r['level'], 'point': r['centroid'],
                           'bounds': list(r['geom'].bounds), 'area': r['area']} for r in regs]
        }

    if action == 'direct_annex':
        src = cmd.get('from')
        dst = cmd.get('to')
        if not src or not dst or src == dst:
            raise ValueError('直接吞并需要指定不同的被吞并国 from 与吞并方 to')
        g_from = load_country_geom(origin, src, cmd.get('fromCode') or codes.get(src), base_borders)
        g_to = load_country_geom(origin, dst, cmd.get('toCode') or codes.get(dst), base_borders)
        if g_from.is_empty or g_to.is_empty:
            raise ValueError('参与吞并的国家版图为空')
        merged = clean(g_to.union(g_from))
        merged_coords = poly_to_coords(merged)
        shapes = {src: display_rings(g_from)}
        return {
            'countryBorders': {src: [], dst: merged_coords},
            'borders': [[], merged_coords],
            'annex': {'from': src, 'to': dst},
            'sequence': {
                'duration': 2.0,
                'ratify': 1.4,
                'shapes': shapes,
                'steps': [
                    {'at': 0, 'title': '吞并宣告', 'text': f'{src} 全境并入 {dst} 版图。', 'marks': [{'shape': src, 'kind': 'award'}]},
                    {'at': 1.4, 'title': '版图合并', 'text': '原国界转省界并复色统一。', 'marks': [{'shape': src, 'kind': 'award'}]}
                ]
            }
        }

    if action == 'split_country':
        cid = cmd.get('country')
        new_id = cmd.get('newId')
        new_name = cmd.get('newName') or new_id
        direction = (cmd.get('direction') or 'east').lower()
        regions = cmd.get('regions')
        if regions is not None and not isinstance(regions, list):
            raise ValueError('分裂选区须为世界坐标和行政层级')
        if direction not in ('east', 'west', 'north', 'south'):
            raise ValueError('无效的国家分裂方向')
        if not cid or not new_id:
            raise ValueError('国家分裂必须指定原国家 country 与新政权 newId')
        code = cmd.get('code') or codes.get(cid)
        g_country = load_country_geom(origin, cid, code, base_borders)
        if g_country.is_empty:
            raise ValueError('目标国家版图为空，无法分裂')
        catalog = {}
        selected_points = {}
        selections = []
        for selection in regions or ():
            point = None if isinstance(selection, str) else Arbitration._selection_point(selection)
            selections.append((selection, point))
            if point is not None:
                selected_points.setdefault(selection['level'], []).append((point.x, point.y))

        def candidates(level=None):
            if level not in catalog:
                catalog[level] = load_country_regions(origin, g_country, code, (level,) if level else (1, 2),
                                                      selected_points.get(level, ()))
            return catalog[level]

        if selections:
            chosen = []
            for selection, point in selections:
                if isinstance(selection, str) and selection.startswith('country:'):
                    iso = selection[8:]
                    if len(iso) != 3 or not iso.isascii() or not iso.isalpha() or not iso.isupper():
                        raise ValueError('国家范围须使用 ISO3')
                    geom = _safe_intersection(g_country, load_country_geom(origin, iso, iso))
                elif isinstance(selection, str):
                    row = next((r for r in candidates() if r['name'] == selection), None)
                    geom = row['geom'] if row else None
                else:
                    rows = [r for r in candidates(selection['level']) if r['geom'].covers(point)]
                    geom = min(rows, key=lambda r: (r['area'], r['geom'].bounds))['geom'] if rows else None
                if geom is None or geom.is_empty:
                    raise ValueError('选区须位于母国，按世界坐标和行政层级选取')
                chosen.append(geom)
            g_breakaway = _safe_union_all(chosen)
        elif len(regs := candidates()) >= 2:
            axis = 0 if direction in ('west', 'east') else 1
            sign = -1 if direction in ('east', 'north') else 1
            ordered = sorted(regs, key=lambda r: (sign * r['centroid'][axis], r['centroid'][1-axis], r['geom'].bounds))
            g_breakaway = _safe_union_all([row['geom'] for row in ordered[:len(ordered)//2]])
        else:
            x0, y0, x1, y1 = g_country.bounds
            mx, my = (x0 + x1) * 0.5, (y0 + y1) * 0.5
            pad = max(x1 - x0, y1 - y0) + 1000.0
            if direction == 'west':
                box = (x0 - pad, y0 - pad, mx, y1 + pad)
            elif direction == 'north':
                box = (x0 - pad, my, x1 + pad, y1 + pad)
            elif direction == 'south':
                box = (x0 - pad, y0 - pad, x1 + pad, my)
            else:
                box = (mx, y0 - pad, x1 + pad, y1 + pad)
            g_breakaway = clean(sh.clip_by_rect(g_country, *box))
        g_remain = _safe_difference(g_country, g_breakaway)
        attached_islets = _attach_coastal_islets(g_country, {new_id: [g_breakaway]}).get(new_id, [])
        if attached_islets:
            expanded = _safe_union_all([g_breakaway, *attached_islets])
            expanded_remainder = _safe_difference(g_country, expanded)
            if not expanded_remainder.is_empty:
                g_breakaway, g_remain = expanded, expanded_remainder
        if g_breakaway.is_empty or g_remain.is_empty:
            raise ValueError('分裂结果导致一侧领土为空，请调整分裂省份或方向')
        try:
            seam = g_breakaway.boundary.intersection(g_remain.boundary)
        except sh.GEOSException:
            seam = sh.intersection(g_breakaway.boundary, g_remain.boundary, grid_size=1.0)
        cut_lines = display_lines(sh.line_merge(seam))
        remain_coords = poly_to_coords(g_remain)
        break_coords = poly_to_coords(g_breakaway)
        shapes = {new_id: display_rings(g_breakaway)}
        if cut_lines:
            shapes[new_id + '-cut'] = cut_lines
        return {
            'countryBorders': {cid: remain_coords, new_id: break_coords},
            'borders': [remain_coords, break_coords],
            'sequence': {
                'duration': 2.6,
                'ratify': 1.8,
                'shapes': shapes,
                'steps': [
                    {'at': 0, 'title': '政权裂解', 'text': f'{new_name} 自 {cid} 分裂独立。', 'marks': ([{'shape': new_id + '-cut', 'kind': 'line'}] if cut_lines else []) + [{'shape': new_id, 'kind': 'award'}]},
                    {'at': 1.8, 'title': '新界确立', 'text': '新政权国界与控制区生效。', 'marks': [{'shape': new_id, 'kind': 'award'}]}
                ]
            }
        }
    raise ValueError('未知政治事件操作: ' + str(action))


def serve():
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    session = None
    for line in sys.stdin:
        try:
            cmd=json.loads(line)
            if cmd['action'] == 'build_territory_atlas':
                from settlement_topology import build_atlas
                reply = build_atlas(cmd['spec'], sys.argv[1])
            elif cmd['action'] == 'refine_territory_cuts':
                from settlement_topology import refine_cuts
                reply = refine_cuts(cmd['atlas'], cmd['cuts'], sys.argv[1])
            elif cmd['action'] in ('list_provinces', 'direct_annex', 'split_country'):
                reply = handle_political_event(cmd, sys.argv[1])
            elif cmd['action']=='begin':
                session=Arbitration(cmd,sys.argv[1])
                reply={
                    'mode':session.mode,
                    'factions':session.factions,
                    'candidates':session.catalog,
                    'recipients':session.recipients,
                    **({'subject':session.subject} if session.subject else {}),
                    **({'fromSide':session.from_side} if session.from_side else {}),
                    **({'toSide':session.to_side} if session.to_side else {}),
                    'preview':session.preview({'action':'preview'})
                }
            elif cmd['action']=='hit':
                reply=session.hit_region(cmd)
            elif cmd['action']=='counties':
                if session is None:
                    raise ValueError('请先发起停战仲裁')
                reply=session.load_counties(cmd['province'], session._current_claims(cmd))
            else:
                preview=session.preview(cmd)
                reply={'preview':preview, 'candidates':session.province_review(preview)}
            print(json.dumps(reply,separators=(',',':'),allow_nan=False),flush=True)
        except Exception as exc:
            import traceback
            traceback.print_exc(file=sys.stderr)
            print(json.dumps({'error':str(exc)}),flush=True)


if __name__=='__main__':
    serve()
