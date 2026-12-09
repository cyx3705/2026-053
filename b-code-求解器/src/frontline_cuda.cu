#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <cuda_runtime.h>
#include <memory>
#include <node_api.h>
#include <stdexcept>
#include <vector>
#include "frontline_frame.hpp"

namespace
{
void require(bool ok, const char *msg)
{
    if (!ok)
        throw std::runtime_error(msg);
}
void check(cudaError_t e)
{
    require(e == cudaSuccess, cudaGetErrorString(e));
}
struct Reader
{
    const unsigned char *p;
    size_t left;
    const void *take(size_t bytes)
    {
        require(bytes <= left, "short packet");
        const auto *at = p;
        p += bytes;
        left -= bytes;
        return at;
    }
    int integer()
    {
        int v;
        std::memcpy(&v, take(sizeof(v)), sizeof(v));
        return v;
    }
};
template <class T> struct Device
{
    T *p = nullptr;
    size_t capacity = 0;
    ~Device()
    {
        cudaFree(p);
    }
    void reserve(size_t n)
    {
        if (n <= capacity)
            return;
        check(cudaFree(p));
        p = nullptr;
        capacity = 0;
        check(cudaMalloc(&p, n * sizeof(T)));
        capacity = n;
    }
    void read(Reader &r, size_t n)
    {
        auto src = r.take(n * sizeof(T));
        reserve(n);
        if (n)
            check(cudaMemcpy(p, src, n * sizeof(T), cudaMemcpyHostToDevice));
    }
};
struct Params
{
    double dx, dy, dt, halfDx, halfDy, ix, iy, ix2, iy2, temp, war, cell, diff, tempRange;
};
struct Drive
{
    double actor, w, cs, sn, pressureResistance;
};
struct Phase
{
    double sn, cs, time;
};
struct Grid
{
    const int *active, *left, *right, *up, *down, *neighbors, *count;
    const float *mob, *arrow, *pressureTransmission, *heatS, *heatC, *heatWeight;
    const double *curvature;
};
struct Launch
{
    int n, bc, attack, pockets, defense, drives;
    const unsigned *band;
    const float *const *spatial;
    const float *shield;
    const Drive *drive;
};
__global__ void buildShield(Grid grid, Launch b, int end, float *values)
{
    const int k = blockIdx.x * blockDim.x + threadIdx.x;
    if (k >= b.bc || !(b.band[k/32] & (1u << (k%32)))) return;
    const int i = grid.active[k];
    double value = 0;
    for (int j = b.drives; j < end; ++j) {
        const double weight = b.spatial[j][i];
        if (weight > .03) value = fmax(value, b.drive[j].w * fmin(1., 4 * weight));
    }
    values[i] = float(value);
}

__global__ void substep(Grid g, Launch b, Params a, Phase phase, const float *p, float *next, unsigned char *affected,
                        float *changes, float *visibleChanges, unsigned char *visibleAffected)
{
    const int lane = blockIdx.x * blockDim.x + threadIdx.x;
    if (lane >= b.bc || !(b.band[lane / 32] & (1u << (lane % 32))))
        return;
    const int k = lane, i = g.active[k];
    const double v = p[i], l = p[g.left[k]], r = p[g.right[k]], u = p[g.up[k]], d = p[g.down[k]];
    const double lap = (l + r - 2 * v) * a.ix2 + (u + d - 2 * v) * a.iy2;
    const double gx = (r - l) * a.halfDx, gy = (u - d) * a.halfDy, len = sqrt(gx * gx + gy * gy),
                 invLen = 1 / (len == 0 ? 1 : len);
    double speed = 0, tug = 0, pocket = 0;
    for (int j = 0; j < b.defense; j++)
    {
        float sp = b.spatial[j][i];
        if (!sp)
            continue;
        const Drive drive = b.drive[j];
        // Match the Float32 rounding in the CPU solver before using FP64 for the impulse.
        if (drive.pressureResistance) {
            sp = __fmul_rn(sp, g.pressureTransmission[i]);
            if (!sp) continue;
        }
        const double angle = drive.actor * (gx * drive.cs + gy * drive.sn) * invLen;
        double factor;
        if (j >= b.pockets)
            factor = angle > 0 ? .30 + .70 * pow(angle, 1.25) : .30;
        else if (affected[i])
            factor = angle > 0 ? .28 + .72 * pow(angle, 1.3) : .28;
        else
            factor = angle > 0 ? .08 + .92 * pow(angle, 1.8) : .08;
        const double force = drive.actor * drive.w * 2.4 * sp * factor;
        if (j < b.attack)
            speed += force;
        else if (j < b.pockets)
            tug += force;
        else
            pocket += force;
    }
    const double mi = g.mob[i], am = g.arrow[i];
    speed =
        speed * am + pocket * fmax(am, .28) + tug * mi + (a.temp + a.tempRange * g.heatWeight[i]) * (g.heatS[i] * phase.sn + g.heatC[i] * phase.cs) * mi;
    if (a.war != 0)
        speed += a.war * (.12 + .88 * mi);
    double resist = 0;
    for (int j = b.defense; j < b.drives; j++)
        if (speed * b.drive[j].actor < 0)
            resist = fmax(resist, .85 * b.drive[j].w * b.spatial[j][i]);
    speed *= 1 - resist;
    const double bx = (v - l) * a.ix, fx = (r - v) * a.ix, by = (v - u) * a.iy, fy = (d - v) * a.iy;
    const bool pos = speed >= 0;
    const double g0 = pos ? fmax(0., bx) : fmin(0., bx), g1 = pos ? fmin(0., fx) : fmax(0., fx);
    const double g2 = pos ? fmax(0., by) : fmin(0., by), g3 = pos ? fmin(0., fy) : fmax(0., fy);
    const double grad = sqrt(g0 * g0 + g1 * g1 + g2 * g2 + g3 * g3);
    const double shield = b.shield ? b.shield[i] : 0;
    double macro = 0;
    if (g.count[k] >= 4 && shield < .995 && affected[i])
    {
        double sum = 0;
        for (int j = 0; j < g.count[k]; j++)
            sum += p[g.neighbors[k * 8 + j]];
        const double delta = sum / g.count[k] - v, excess = fabs(delta);
        if (excess > .4 * a.cell)
        {
            const double x = fmin(1., fmax(0., (excess - .4 * a.cell) / (.9 * a.cell)));
            const double calm = fmax(0., phase.time - double(changes[i]));
            const double u = fmin(1., fmax(0., (calm - 1.5) / 12.5));
            double timeMult = 1. + 4.5 * (u * u * (3 - 2 * u));
            if (calm >= 5. && delta * v < 0. && excess > .75 * a.cell)
            {
                const double neck = fmin(1., fmax(0., (excess - .75 * a.cell) / (.8 * a.cell)));
                const double age5 = fmin(1., (calm - 5.) / 3.);
                timeMult += 10. * (neck * neck * (3 - 2 * neck)) * (age5 * age5 * (3 - 2 * age5));
            }
            macro = a.dt * 900 * timeMult * (x * x * (3 - 2 * x)) * (1 - shield) * g.curvature[i] *
                    fmin(2., fmax(-2., delta / (4 * a.cell)));
        }
    }
    const double nv = v - a.dt * speed * grad + a.dt * a.diff * lap + macro;
    next[i] = float(nv);
    if ((v < 0) != (nv < 0))
    {
        changes[i] = float(phase.time + a.dt * fabs(v) / (fabs(v) + fabs(nv)));
        visibleChanges[i] = changes[i];
        affected[i] = visibleAffected[i] = 1;
    }
}

// Preserve the Float32 store between sweeps and the original double arithmetic.
__device__ float relaxed(const float *p, Grid grid, int k, Params a, bool reverse)
{
    const double v = p[grid.active[k]];
    if (reverse && fabs(v) <= 3500)
        return float(v);
    const double l = p[grid.left[k]], r = p[grid.right[k]], u = p[grid.up[k]], d = p[grid.down[k]];
    if (v == 0 || (v < 0) != (l < 0) || (v < 0) != (r < 0) || (v < 0) != (u < 0) || (v < 0) != (d < 0)) {
        if (fabs(v) <= 2 * a.cell)
            return float(v);
        const double target = v > 0 ? 1.5 * a.cell : -1.5 * a.cell;
        const double nv = v + .5 * (target - v);
        return float(v > 0 ? fmax(.001, nv) : fmin(-.001, nv));
    }
    const double ax = fmin(fabs(l), fabs(r)), ay = fmin(fabs(u), fabs(d));
    if (ax >= 29999 && ay >= 29999)
        return float(v);
    double distance;
    if (ax + a.dx <= ay) distance = ax + a.dx;
    else if (ay + a.dy <= ax) distance = ay + a.dy;
    else {
        const double ix2 = 1 / (a.dx*a.dx), iy2 = 1 / (a.dy*a.dy);
        const double sum = ix2 + iy2, diff = ax - ay;
        distance = (ax*ix2 + ay*iy2 + sqrt(fmax(0., sum - ix2*iy2*diff*diff))) / sum;
    }
    const double target = (v > 0 ? 1 : -1) * fmin(30000., distance);
    const double nv = v + (fabs(v) > 3500 ? .75 : .15) * (target - v);
    return float(v > 0 ? fmax(.001, fmin(30000., nv)) : fmin(-.001, fmax(-30000., nv)));
}
__global__ void relaxForward(const float *src, float *dst, Grid grid, int ac, Params a)
{
    const int k = blockIdx.x * blockDim.x + threadIdx.x;
    if (k < ac) dst[grid.active[k]] = relaxed(src, grid, k, a, false);
}
// Right and bottom neighbours must be finished before a cell, left and top after it.
// Parallel tiles on one diagonal have no common edges.
constexpr int tileSize = 32;
__global__ void relaxReverse(float *field, Grid grid, const int *lanes, Params a,
                             int width, int height, int diagonal, int firstTileX)
{
    const int tileX = firstTileX + blockIdx.x, tileY = diagonal - tileX;
    const int x = tileX * tileSize + threadIdx.x;
    for (int line = 2 * (tileSize-1); line >= 0; --line) {
        const int localY = line - int(threadIdx.x), y = tileY * tileSize + localY;
        if (localY >= 0 && localY < tileSize && x < width && y < height) {
            const int i = y * width + x, k = lanes[i];
            if (k >= 0) field[i] = relaxed(field, grid, k, a, true);
        }
        __syncwarp();
    }
}

__global__ void extendOutside(float *field, const int *outside, const int *nearest, int count)
{
    const int k = blockIdx.x * blockDim.x + threadIdx.x;
    if (k < count) field[outside[k]] = nearest[k] < 0 ? nanf("") : field[nearest[k]];
}
__global__ void findBand(Grid grid, const float *field, int ac, unsigned *words, unsigned *visibleWords)
{
    const int k = blockIdx.x * blockDim.x + threadIdx.x;
    bool selected = false;
    if (k < ac) {
        const float v = field[grid.active[k]];
        const bool side = v < 0;
        selected = fabsf(v) <= 20000 || side != (field[grid.left[k]] < 0) || side != (field[grid.right[k]] < 0)
                 || side != (field[grid.up[k]] < 0) || side != (field[grid.down[k]] < 0);
    }
    const unsigned mask = __ballot_sync(0xffffffffu, selected);
    if (k < ac && k % 32 == 0) words[k / 32] = visibleWords[k / 32] = mask;
}

// A CPU observer needs the field for control history and checkpoints. Publish only
// changed Float32 words to mapped, page-locked memory. Neither full field crosses
// PCIe during a resident tick, and JS reads this mirror without another copy.
__global__ void publishChanges(const float *before, const float *after, float *visible, int n)
{
    const int i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i < n && __float_as_uint(before[i]) != __float_as_uint(after[i])) visible[i] = after[i];
}

struct Mirror {
    unsigned char *host = nullptr, *device = nullptr;
    napi_ref ref = nullptr;
    napi_value bind(napi_env env, int n, int words) {
        // Views of an old epoch can outlive this solver binding. The ArrayBuffer
        // finalizer owns the allocation until its last JS view is released.
        if (ref) {
            napi_delete_reference(env, ref);
            ref = nullptr;
        }
        const size_t bytes = size_t(n)*9 + words*sizeof(unsigned);
        check(cudaHostAlloc(&host, bytes, cudaHostAllocMapped));
        napi_value buffer;
        if (napi_create_external_arraybuffer(env, host, bytes,
            [](napi_env, void *ptr, void *){ cudaFreeHost(ptr); }, nullptr, &buffer) != napi_ok) {
            cudaFreeHost(host);
            throw std::runtime_error("Cannot expose CUDA host mirror");
        }
        check(cudaHostGetDevicePointer(&device, host, 0));
        require(napi_create_reference(env, buffer, 1, &ref) == napi_ok, "Cannot retain CUDA host mirror");
        return buffer;
    }
};

struct Solver
{
    FramePreparation frames;
    int n = 0, ac = 0, width = 0;
    std::vector<std::unique_ptr<Device<float>>> slots;
    Device<const float *> spatial;
    Device<int> indices, cellLanes, outside;
    Device<unsigned> band;
    bool resident = false;
    Device<float> fields, phi, next, shield, previous, changeTimes;
    Device<double> curvature;
    Device<Drive> drives;
    Device<unsigned char> affected;
    Mirror mirror;
    void init(Reader &in)
    {
        n = in.integer();
        ac = in.integer();
        require(n > 0 && n <= 4000000 && ac >= 0 && ac <= n, "invalid grid");
        width = in.integer();
        require(width > 0 && n % width == 0, "invalid grid width");
        const size_t count = size_t(ac) * 14;
        std::vector<int> ids(count);
        std::memcpy(ids.data(), in.take(count * 4), count * 4);
        for (size_t j = 0; j < count; j++)
            require(ids[j] >= 0 && ids[j] < (j < 13ull * ac ? n : 9), "invalid grid index");
        std::vector<int> laneForCell(n, -1);
        for (int k = 0; k < ac; ++k) laneForCell[ids[k]] = k;
        cellLanes.reserve(n);
        check(cudaMemcpy(cellLanes.p, laneForCell.data(), n * sizeof(int), cudaMemcpyHostToDevice));
        indices.reserve(count);
        if (count)
            check(cudaMemcpy(indices.p, ids.data(), count * 4, cudaMemcpyHostToDevice));
        fields.read(in, size_t(n) * 6);
        curvature.read(in, n);
        const int oc = n - ac;
        std::vector<int> padding(size_t(oc) * 2);
        if (oc) {
            std::memcpy(padding.data(), in.take(padding.size()*sizeof(int)), padding.size()*sizeof(int));
            for (int j=0; j<oc; ++j) {
                const int i = padding[j], nearest = padding[j+oc];
                require(i >= 0 && i < n && laneForCell[i] == -1 && (j == 0 || i > padding[j-1]), "invalid outside index");
                require(nearest == -1 || (nearest >= 0 && nearest < n && (laneForCell[nearest] >= 0 || nearest == i)), "invalid nearest index");
            }
            outside.reserve(padding.size());
            check(cudaMemcpy(outside.p, padding.data(), padding.size()*sizeof(int), cudaMemcpyHostToDevice));
        }
        resident = false;
        slots.clear();

    }
    void updateMobility(Reader &in) {
        require(n > 0, "missing grid");
        const size_t bytes = 3ull*n*sizeof(float);
        check(cudaMemcpy(fields.p, in.take(bytes), bytes, cudaMemcpyHostToDevice));
        curvature.read(in,n);
    }
    void updateHeat(Reader &in) {
        require(n > 0, "missing grid");
        const size_t bytes = 2ull*n*sizeof(float);
        check(cudaMemcpy(fields.p + 3ull*n, in.take(bytes), bytes, cudaMemcpyHostToDevice));
    }
    void tick(Reader &in)
    {
        const int bc = in.integer(), sub = in.integer(), attack = in.integer(), pockets = in.integer(),
                  defense = in.integer(), count = in.integer();
        const int updates = in.integer();
        const int shieldCount = in.integer();
        require(n > 0 && bc >= 0 && bc <= ac && sub > 0 && sub <= 65536 && attack >= 0 && attack <= pockets &&
                    pockets <= defense && defense <= count && count <= 4096 && shieldCount >= 0 && shieldCount <= count-defense,
                "invalid tick");
        const bool upload = in.integer() != 0;
        require(upload || resident, "missing resident field");
        Params params;
        std::memcpy(&params, in.take(sizeof(params)), sizeof(params));
        std::vector<Phase> phases(sub);
        std::memcpy(phases.data(), in.take(sizeof(Phase) * sub), sizeof(Phase) * sub);
        drives.read(in, count);
        require(updates >= 0 && updates <= count, "invalid drive updates");
        std::vector<int> ids(count);
        std::memcpy(ids.data(), in.take(count * sizeof(int)), count * sizeof(int));
        for (int j = 0; j < updates; j++)
        {
            const int id = in.integer();
            require(id >= 0 && id < 4096, "invalid drive slot");
            if (size_t(id) >= slots.size())
                slots.resize(id + 1);
            if (!slots[id])
                slots[id] = std::make_unique<Device<float>>();
            slots[id]->read(in, n);
        }
        std::vector<const float *> pointers(count);
        for (int j = 0; j < count; j++)
        {
            const int id = ids[j];
            require(id >= 0 && size_t(id) < slots.size() && slots[id], "unknown drive slot");
            pointers[j] = slots[id]->p;
        }
        spatial.reserve(count);
        if (count)
            check(cudaMemcpy(spatial.p, pointers.data(), count * sizeof(float *), cudaMemcpyHostToDevice));
        const int words = (ac + 31) / 32;
        auto visible = reinterpret_cast<float *>(mirror.device);
        auto visibleChanges = visible + n;
        auto bandMask = reinterpret_cast<unsigned *>(visibleChanges + n);
        auto visibleAffected = reinterpret_cast<unsigned char *>(bandMask + words);
        if (upload) {
            auto values = in.take(n*sizeof(float));
            phi.reserve(n);
            check(cudaMemcpy(phi.p, values, n*sizeof(float), cudaMemcpyHostToDevice));
            std::memcpy(mirror.host, values, n*sizeof(float));
        }
        next.reserve(n);
        previous.reserve(n);
        check(cudaMemcpyAsync(next.p, phi.p, n*sizeof(float), cudaMemcpyDeviceToDevice));
        check(cudaMemcpyAsync(previous.p, phi.p, n*sizeof(float), cudaMemcpyDeviceToDevice));
        if (shieldCount) shield.reserve(n);
        if (upload) {
            auto flags = in.take(n);
            affected.reserve(n);
            check(cudaMemcpy(affected.p, flags, n, cudaMemcpyHostToDevice));
            std::memcpy(mirror.host + 8ull*n + 4ull*words, flags, n);
            auto history = in.take(n*sizeof(float));
            changeTimes.reserve(n);
            check(cudaMemcpy(changeTimes.p, history, n*sizeof(float), cudaMemcpyHostToDevice));
            std::memcpy(mirror.host + 4ull*n, history, n*sizeof(float));
        }
        auto idx = indices.p;
        auto f = fields.p;
        Grid grid{idx, idx + ac, idx + 2 * ac, idx + 3 * ac, idx + 4 * ac, idx + 5 * ac, idx + 13 * ac,
                  f, f + n, f + 2 * n, f + 3 * n, f + 4 * n, f + 5 * n, curvature.p};
        band.reserve(words);
        if (upload && ac) {
            findBand<<<(ac+127)/128,128>>>(grid, phi.p, ac, band.p, bandMask);
            check(cudaGetLastError());
        }
        Launch launch{n, ac, attack, pockets, defense, count-shieldCount, band.p, spatial.p, shieldCount ? shield.p : nullptr,
                      drives.p};
        if (bc && shieldCount) {
            buildShield<<<(ac+127)/128,128>>>(grid, launch, count, shield.p);
            check(cudaGetLastError());
        }
        auto src = phi.p, dst = next.p;
        for (int s = 0; bc && s < sub; s++)
        {
            substep<<<(ac + 127) / 128, 128>>>(grid, launch, params, phases[s], src, dst, affected.p, changeTimes.p, visibleChanges, visibleAffected);
            check(cudaGetLastError());
            std::swap(src, dst);
        }
        if (ac) {
            relaxForward<<<(ac + 127) / 128, 128>>>(src, dst, grid, ac, params);
            check(cudaGetLastError());
            const int height = n / width;
            const int cols = (width + tileSize - 1) / tileSize, rows = (height + tileSize - 1) / tileSize;
            for (int diag = rows + cols - 2; diag >= 0; --diag) {
                const int first = std::max(0, diag - rows + 1), last = std::min(cols - 1, diag);
                relaxReverse<<<last-first+1,tileSize>>>(dst, grid, cellLanes.p, params, width, height, diag, first);
                check(cudaGetLastError());
            }
        }
        if (n > ac) {
            extendOutside<<<(n-ac+127)/128,128>>>(dst, outside.p, outside.p+(n-ac), n-ac);
            check(cudaGetLastError());
        }
        if (ac) {
            findBand<<<(ac+127)/128,128>>>(grid, dst, ac, band.p, bandMask);
            check(cudaGetLastError());
        }
        if (dst != phi.p) std::swap(phi.p,next.p);
        resident = true;
        publishChanges<<<(n+255)/256,256>>>(previous.p, dst, visible, n);
        check(cudaGetLastError());
        check(cudaStreamSynchronize(cudaStreamPerThread));
    }
};
} // namespace
static napi_value dispatch(napi_env env, napi_callback_info info)
{
    try
    {
        size_t argc = 1;
        napi_value arg;
        void *context = nullptr;
        require(napi_get_cb_info(env, info, &argc, &arg, nullptr, &context) == napi_ok && argc == 1, "expected packet");
        void *data = nullptr;
        size_t size = 0;
        require(napi_get_arraybuffer_info(env, arg, &data, &size) == napi_ok && size >= 4 && size <= 128u * 1024 * 1024,
                "invalid packet size");
        auto &solver = *static_cast<Solver *>(context);
        Reader in{static_cast<unsigned char *>(data), size};
        const int op = in.integer();
        napi_value result;
        if (op == 4) {
            solver.init(in);
            result = solver.mirror.bind(env, solver.n, (solver.ac+31)/32);
        } else if (op == 5) {
            solver.updateMobility(in);
            napi_get_undefined(env, &result);
        } else if (op == 6) {
            solver.updateHeat(in);
            napi_get_undefined(env, &result);
        } else if (op == 2) {
            solver.tick(in);
            napi_get_undefined(env, &result);
        } else {
            throw std::runtime_error("unknown operation");
        }
        require(!in.left, "trailing data");
        return result;
    }
    catch (const std::exception &e)
    {
        napi_throw_error(env, nullptr, e.what());
        return nullptr;
    }
}
#ifdef _WIN32
// Called only by the session Worker. Keep the process and its HTTP thread independently schedulable.
static napi_value reserveCpus(napi_env env, napi_callback_info info)
{
    napi_value list;
    size_t argc = 1;
    void* context = nullptr;
    uint32_t length = 0;
    GROUP_AFFINITY affinity{};
    if (napi_get_cb_info(env, info, &argc, &list, nullptr, &context) != napi_ok || argc != 1 ||
        napi_get_array_length(env, list, &length) != napi_ok ||
        GetActiveProcessorGroupCount() != 1 || !GetThreadGroupAffinity(GetCurrentThread(), &affinity))
    {
        napi_throw_error(env, nullptr, "CPU reservation requires one Windows processor group");
        return nullptr;
    }
    DWORD_PTR mask = affinity.Mask;
    const DWORD active = GetActiveProcessorCount(0);
    for (uint32_t i = 0; i < length; ++i)
    {
        napi_value item;
        double cpu;
        if (napi_get_element(env, list, i, &item) != napi_ok || napi_get_value_double(env, item, &cpu) != napi_ok ||
            !std::isfinite(cpu) || cpu < 0 || cpu >= active || cpu >= sizeof(mask)*8 || cpu != std::floor(cpu))
        {
            napi_throw_range_error(env, nullptr, "Invalid logical processor number");
            return nullptr;
        }
        mask &= ~(DWORD_PTR{1} << static_cast<unsigned>(cpu));
    }
    if (!mask || !SetThreadAffinityMask(GetCurrentThread(), mask))
    {
        napi_throw_error(env, nullptr, "No usable solver CPU affinity mask");
        return nullptr;
    }
    napi_value result;
    static_cast<Solver*>(context)->frames.useCpuMask(mask);
    napi_create_uint32(env, GetCurrentThreadId(), &result);
    return result;
}
#endif
NAPI_MODULE_INIT()
{
    // Sleeping here lets the CPU render other frames while a substep is in flight.
    const auto status = cudaSetDeviceFlags(cudaDeviceScheduleBlockingSync);
    if (status != cudaSuccess)
    {
        napi_throw_error(env, nullptr, cudaGetErrorString(status));
        return nullptr;
    }
    auto solver = new Solver;
    if (napi_add_env_cleanup_hook(env, [](void *ptr) { delete static_cast<Solver *>(ptr); }, solver) != napi_ok)
    {
        delete solver;
        return nullptr;
    }
    napi_value run;
    napi_create_function(env, "dispatch", NAPI_AUTO_LENGTH, dispatch, solver, &run);
    solver->frames.bind(env, run);
#ifdef _WIN32
    napi_value reserve;
    napi_create_function(env, "reserveCpus", NAPI_AUTO_LENGTH, reserveCpus, solver, &reserve);
    napi_set_named_property(env, run, "reserveCpus", reserve);
#endif
    return run;
}
