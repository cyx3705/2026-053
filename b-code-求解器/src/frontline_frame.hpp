#pragma once
#include "../include/thread_pool.hpp"
#include <node_api.h>
#include <array>
#include <bitset>
#include <memory>
#include <stdexcept>

// The session Worker owns the arrays. Native jobs join before the N-API call returns.
class FramePreparation {
    std::unique_ptr<nomos::ThreadPool> pool_;
    static unsigned availableProcessors() {
#ifdef _WIN32
        GROUP_AFFINITY affinity{};
        if (GetActiveProcessorGroupCount() == 1 && GetThreadGroupAffinity(GetCurrentThread(), &affinity)) {
            return static_cast<unsigned>(std::bitset<sizeof(affinity.Mask)*8>(affinity.Mask).count());
        }
#endif
        return std::max(1u, std::thread::hardware_concurrency());
    }
    unsigned budget_ = nomos::detail::resolvePoolThreadCount(availableProcessors());
#ifdef _WIN32
    DWORD_PTR cpuMask_ = 0;
#endif

    struct Field { float* values; size_t size; };
    static Field field(napi_env env, napi_value value) {
        napi_typedarray_type type;
        size_t size;
        void* data;
        if (napi_get_typedarray_info(env, value, &type, &size, &data, nullptr, nullptr) != napi_ok ||
            type != napi_float32_array || (!data && size))
            throw std::runtime_error("Expected Float32 grid");
        return {static_cast<float*>(data), size};
    }

    template<class F> size_t ranges(size_t cells, size_t grain, F fn) {
        size_t lanes = std::min<size_t>(budget_, std::max<size_t>(1, cells / grain));
        if (lanes == 1) { fn(0, cells); return 1; }
        if (!pool_ || pool_->size() < lanes) {
            pool_.reset();
            pool_ = std::make_unique<nomos::ThreadPool>(static_cast<unsigned>(lanes), budget_);
            if (pool_->size() < lanes) budget_ = static_cast<unsigned>(pool_->size());
#ifdef _WIN32
            if (cpuMask_) {
                std::atomic<bool> applied{true};
                pool_->runWorkers(pool_->size(), [&](size_t id, size_t) {
                    if (id && !SetThreadAffinityMask(GetCurrentThread(),cpuMask_)) applied=false;
                });
                if (!applied) {
                    budget_ = 1;
                    pool_ = std::make_unique<nomos::ThreadPool>(1);
                }
            }
#endif
        }
        lanes=std::min(lanes,pool_->size());
        pool_->runWorkers(lanes, [&](size_t id, size_t count) {
            fn(cells * id / count, cells * (id + 1) / count);
        });
        return lanes;
    }

    template<size_t N, class F> static napi_value invoke(napi_env env, napi_callback_info info, F fn) {
        try {
            size_t count = N;
            std::array<napi_value,N> args;
            void* self;
            if (napi_get_cb_info(env, info, &count, args.data(), nullptr, &self) != napi_ok || count != N)
                throw std::runtime_error("Invalid frame arguments");
            const auto lanes = fn(*static_cast<FramePreparation*>(self), args);
            napi_value result;
            napi_create_uint32(env, static_cast<uint32_t>(lanes), &result);
            return result;
        } catch (const std::exception& e) {
            napi_throw_error(env, nullptr, e.what());
            return nullptr;
        }
    }

    static napi_value append(napi_env env, napi_callback_info info) {
        return invoke<8>(env, info, [&](FramePreparation& self, const auto& args) {
            const auto phi=field(env,args[0]), snapshot=field(env,args[1]);
            const auto low=field(env,args[2]), high=field(env,args[3]);
            const auto a=field(env,args[4]), b=field(env,args[5]);
            bool reset, advance;
            const auto n=phi.size;
            if (snapshot.size!=n || low.size!=n || high.size!=n || a.size!=n || b.size!=n ||
                napi_get_value_bool(env,args[6],&reset)!=napi_ok || napi_get_value_bool(env,args[7],&advance)!=napi_ok)
                throw std::runtime_error("Invalid rolling window inputs");
            return self.ranges(n,8192,[&](size_t begin,size_t end) {
                for (size_t i=begin; i<end; ++i) {
                    const float v=phi.values[i];
                    snapshot.values[i]=v;
                    if (reset || v<low.values[i]) low.values[i]=v;
                    if (reset || v>high.values[i]) high.values[i]=v;
                    if (advance) {
                        if (v>a.values[i]) a.values[i]=v;
                        if (v<b.values[i]) b.values[i]=v;
                    }
                }
            });
        });
    }

    static napi_value pack(napi_env env, napi_callback_info info) {
        return invoke<6>(env, info, [&](FramePreparation& self, const auto& args) {
            const auto phi = field(env, args[0]), high = field(env, args[1]), low = field(env, args[2]);
            const auto a = field(env, args[3]), b = field(env, args[4]), out = field(env, args[5]);
            const auto n = phi.size;
            if (high.size != n || low.size != n || a.size != n || b.size != n || out.size != n*5)
                throw std::runtime_error("Frame grid sizes differ");
            return self.ranges(n, 8192, [&](size_t begin, size_t end) {
                for (size_t i=begin; i<end; ++i) {
                    float* dst = out.values + 5*i;
                    dst[0]=phi.values[i]; dst[1]=high.values[i]; dst[2]=low.values[i];
                    dst[3]=a.values[i]; dst[4]=b.values[i];
                }
            });
        });
    }

    static napi_value history(napi_env env, napi_callback_info info) {
        return invoke<2>(env, info, [&](FramePreparation& self, const auto& args) {
            uint32_t depth, highs;
            if (napi_get_array_length(env,args[0],&depth)!=napi_ok || !depth ||
                napi_get_array_length(env,args[1],&highs)!=napi_ok || highs!=depth)
                throw std::runtime_error("Invalid history depth");
            std::vector<Field> low(depth), high(depth);
            for (uint32_t j=0; j<depth; ++j) {
                napi_value l,h;
                if (napi_get_element(env,args[0],j,&l)!=napi_ok || napi_get_element(env,args[1],j,&h)!=napi_ok)
                    throw std::runtime_error("Missing history grid");
                low[j]=field(env,l); high[j]=field(env,h);
                if (low[j].size!=low[0].size || high[j].size!=low[0].size)
                    throw std::runtime_error("History grid sizes differ");
            }
            // A cell's prefix extrema depend on its preceding time sample, never on a neighbouring cell.
            return self.ranges(low[0].size, std::max<size_t>(1024,16384/depth), [&](size_t begin,size_t end) {
                for (size_t j=1; j<depth; ++j) {
                    for (size_t i=begin; i<end; ++i) {
                        const float v=low[j].values[i], pl=low[j-1].values[i], ph=high[j-1].values[i];
                        if (pl<v) low[j].values[i]=pl;
                        high[j].values[i]=v>ph?v:ph;
                    }
                }
            });
        });
    }
public:
#ifdef _WIN32
    void useCpuMask(DWORD_PTR mask) {
        if (cpuMask_==mask) return;
        pool_.reset();
        cpuMask_=mask;
        const auto available=std::bitset<sizeof(mask)*8>(mask).count();
        budget_ = nomos::detail::resolvePoolThreadCount(static_cast<unsigned>(available));
    }
#endif
    void bind(napi_env env, napi_value dispatch) {
        const napi_property_descriptor methods[] = {
            {"appendSample",nullptr,append,nullptr,nullptr,nullptr,napi_default,this},
            {"packField",nullptr,pack,nullptr,nullptr,nullptr,napi_default,this},
            {"rebuildHistory",nullptr,history,nullptr,nullptr,nullptr,napi_default,this}
        };
        napi_define_properties(env,dispatch,sizeof(methods)/sizeof(methods[0]),methods);
    }
};
