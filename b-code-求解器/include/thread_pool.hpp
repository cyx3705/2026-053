#pragma once

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdlib>
#include <exception>
#include <functional>
#include <mutex>
#include <system_error>
#include <thread>
#include <vector>

namespace nomos {

namespace detail {

inline bool& inPoolWorkerFlag() noexcept {
    thread_local bool inPool = false;
    return inPool;
}

inline unsigned resolvePoolThreadCount(unsigned available = 0) noexcept {
    const unsigned hw = std::thread::hardware_concurrency();
    const unsigned fallback = available ? available : std::clamp(hw == 0u ? 4u : hw, 2u, 16u);
#ifdef _WIN32
    char* envVal = nullptr;
    std::size_t envLen = 0;
    if (_dupenv_s(&envVal, &envLen, "NOMOS_CPP_THREADS") != 0) return fallback;
#else
    const char* envVal = std::getenv("NOMOS_CPP_THREADS");
#endif
    if (!envVal) return fallback;
    char* endp = nullptr;
    const long parsed = std::strtol(envVal, &endp, 10);
    const bool valid = endp != envVal && *endp == '\0' && parsed > 0 && (available || parsed <= 32);
#ifdef _WIN32
    std::free(envVal);
#endif
    if (!valid) return fallback;
    return static_cast<unsigned>(std::min<unsigned long>(parsed, available ? available : 32u));
}

} // namespace detail

/** Persistent zero-dependency C++17 worker pool shared across compute operations. */
class ThreadPool {
    struct Job {
        std::size_t activeWorkers = 0;
        std::function<void(std::size_t, std::size_t)> fn;
        std::atomic<std::size_t> remaining{0};
        std::mutex errMu;
        std::exception_ptr err;
    };

    std::mutex dispatchMu_;
    std::mutex queueMu_;
    std::condition_variable cvWork_;
    std::condition_variable cvDone_;
    std::vector<std::thread> workers_;
    Job* currentJob_ = nullptr;
    std::size_t epoch_ = 0;
    bool stop_ = false;
    unsigned totalThreads_ = 1;

    void workerLoop(std::size_t workerId) {
        detail::inPoolWorkerFlag() = true;
        std::size_t seenEpoch = 0;
        for (;;) {
            Job* job = nullptr;
            {
                std::unique_lock<std::mutex> lock(queueMu_);
                cvWork_.wait(lock, [&] { return stop_ || epoch_ != seenEpoch; });
                if (stop_) return;
                seenEpoch = epoch_;
                job = currentJob_;
                // Only participating workers keep the stack-allocated Job alive after unlock.
                if (!job || workerId >= job->activeWorkers) continue;
            }
            try {
                job->fn(workerId, job->activeWorkers);
            } catch (...) {
                std::lock_guard<std::mutex> elock(job->errMu);
                if (!job->err) job->err = std::current_exception();
            }
            if (job->remaining.fetch_sub(1, std::memory_order_acq_rel) == 1) {
                std::lock_guard<std::mutex> lock(queueMu_);
                cvDone_.notify_all();
            }
        }
    }

public:
    explicit ThreadPool(unsigned threadCount = detail::resolvePoolThreadCount(), unsigned limit = 32u) {
        totalThreads_ = std::clamp(threadCount, 1u, std::max(1u, limit));
        if (totalThreads_ > 1u) {
            workers_.reserve(static_cast<std::size_t>(totalThreads_ - 1u));
            for (unsigned i = 1u; i < totalThreads_; ++i) {
                try {
                    workers_.emplace_back(&ThreadPool::workerLoop, this, static_cast<std::size_t>(i));
                } catch (const std::system_error&) {
                    totalThreads_ = i;
                    break;
                }
            }
        }
    }

    ~ThreadPool() {
        {
            std::lock_guard<std::mutex> lock(queueMu_);
            stop_ = true;
            ++epoch_;
        }
        cvWork_.notify_all();
        for (auto& w : workers_) {
            if (w.joinable()) w.join();
        }
    }

    ThreadPool(const ThreadPool&) = delete;
    ThreadPool& operator=(const ThreadPool&) = delete;

    std::size_t size() const noexcept {
        return static_cast<std::size_t>(totalThreads_);
    }

    template <typename Fn>
    void runWorkers(std::size_t maxWorkers, Fn&& fn) {
        if (maxWorkers == 0) return;
        const std::size_t nWorkers = std::min(maxWorkers, size());
        if (nWorkers <= 1 || detail::inPoolWorkerFlag()) {
            fn(std::size_t{0}, std::size_t{1});
            return;
        }
        std::lock_guard<std::mutex> dlock(dispatchMu_);
        Job job;
        job.activeWorkers = nWorkers;
        job.fn = [&](std::size_t wid, std::size_t total) { fn(wid, total); };
        // Only the nWorkers - 1 background threads decrement remaining; caller runs wid 0 directly.
        job.remaining.store(nWorkers - 1, std::memory_order_release);
        {
            std::lock_guard<std::mutex> lock(queueMu_);
            currentJob_ = &job;
            ++epoch_;
        }
        cvWork_.notify_all();

        try {
            fn(std::size_t{0}, nWorkers);
        } catch (...) {
            std::lock_guard<std::mutex> elock(job.errMu);
            if (!job.err) job.err = std::current_exception();
        }

        {
            std::unique_lock<std::mutex> lock(queueMu_);
            cvDone_.wait(lock, [&] { return job.remaining.load(std::memory_order_acquire) == 0; });
            currentJob_ = nullptr;
        }
        if (job.err) std::rethrow_exception(job.err);
    }

    template <typename Fn>
    void parallelFor(std::size_t count, std::size_t grain, Fn&& fn) {
        if (count == 0) return;
        const std::size_t effGrain = std::max<std::size_t>(1, grain);
        if (count <= effGrain || size() <= 1 || detail::inPoolWorkerFlag()) {
            for (std::size_t i = 0; i < count; ++i) fn(i);
            return;
        }
        const std::size_t tasks = (count + effGrain - 1) / effGrain;
        std::atomic<std::size_t> cursor{0};
        runWorkers(tasks, [&](std::size_t, std::size_t) {
            for (;;) {
                const std::size_t begin = cursor.fetch_add(effGrain, std::memory_order_relaxed);
                if (begin >= count) break;
                const std::size_t end = std::min(count, begin + effGrain);
                for (std::size_t i = begin; i < end; ++i) fn(i);
            }
        });
    }
};

inline ThreadPool& globalThreadPool() {
    static ThreadPool pool;
    return pool;
}

} // namespace nomos
