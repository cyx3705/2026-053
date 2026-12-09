#define NOMINMAX
#include "raster_tiles.hpp"
#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <fstream>
#include <io.h>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

namespace {
enum class Outcome { Success = 0, InvalidInput = 1, Unavailable = 2, Conflict = 3, CapacityExceeded = 4, NotFound = 5 };
enum class Encoding { Json = 0, Text = 1, Binary = 2 };

struct Result {
    Outcome outcome = Outcome::Success;
    Encoding encoding = Encoding::Json;
    std::string body;
    std::map<std::string, std::string> metadata;
};

using Parameters = std::map<std::string, std::string>;

constexpr std::uint32_t maxHeader = 1024 * 1024, maxPayload = 96 * 1024 * 1024;
bool readExact(char* p, std::size_t n) { return bool(std::cin.read(p, static_cast<std::streamsize>(n))); }

double number(const Parameters& q, const char* key, double fallback, double low, double high) {
    auto it = q.find(key);
    if (it == q.end()) return fallback;
    std::size_t consumed = 0;
    double n = std::stod(it->second, &consumed);
    if (consumed != it->second.size() || !std::isfinite(n) || n < low || n > high) throw std::invalid_argument(key);
    return n;
}

class JsonReader {
    const char* p_;
    const char* end_;
    void ws() {
        while (p_ < end_ && (*p_ == ' ' || *p_ == '\t' || *p_ == '\r' || *p_ == '\n')) ++p_;
    }
    char peek() { ws(); if (p_ >= end_) throw std::runtime_error("Unexpected EOF"); return *p_; }
    void expect(char c) { if (peek() != c) throw std::runtime_error("Unexpected token"); ++p_; }
    static unsigned hex4(const char* s) {
        unsigned v = 0;
        for (int i = 0; i < 4; ++i) {
            char c = s[i];
            v <<= 4;
            if (c >= '0' && c <= '9') v |= unsigned(c - '0');
            else if (c >= 'a' && c <= 'f') v |= unsigned(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') v |= unsigned(c - 'A' + 10);
            else throw std::runtime_error("Invalid unicode escape");
        }
        return v;
    }
    static void appendUtf8(std::string& out, std::uint32_t cp) {
        if (cp <= 0x7Fu) {
            out.push_back(static_cast<char>(cp));
        } else if (cp <= 0x7FFu) {
            out.push_back(static_cast<char>(0xC0u | (cp >> 6)));
            out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
        } else if (cp <= 0xFFFFu) {
            out.push_back(static_cast<char>(0xE0u | (cp >> 12)));
            out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
            out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
        } else if (cp <= 0x10FFFFu) {
            out.push_back(static_cast<char>(0xF0u | (cp >> 18)));
            out.push_back(static_cast<char>(0x80u | ((cp >> 12) & 0x3Fu)));
            out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
            out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
        } else {
            throw std::runtime_error("Invalid unicode codepoint");
        }
    }
public:
    JsonReader(const char* data, std::size_t len) : p_(data), end_(data + len) {}
    bool atEnd() { ws(); return p_ == end_; }
    char nextType() { return peek(); }
    void expectChar(char c) { expect(c); }
    std::string parseString() {
        expect('"');
        std::string out;
        while (p_ < end_) {
            unsigned char ch = static_cast<unsigned char>(*p_++);
            if (ch == '"') return out;
            if (ch < 0x20) throw std::runtime_error("Control character in string");
            if (ch != '\\') { out.push_back(static_cast<char>(ch)); continue; }
            if (p_ >= end_) throw std::runtime_error("Incomplete escape");
            char esc = *p_++;
            switch (esc) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    if (end_ - p_ < 4) throw std::runtime_error("Incomplete unicode escape");
                    std::uint32_t cp = hex4(p_);
                    p_ += 4;
                    if (cp >= 0xD800u && cp <= 0xDBFFu) {
                        if (end_ - p_ < 6 || p_[0] != '\\' || p_[1] != 'u') throw std::runtime_error("Invalid surrogate");
                        std::uint32_t lo = hex4(p_ + 2);
                        if (lo < 0xDC00u || lo > 0xDFFFu) throw std::runtime_error("Invalid low surrogate");
                        p_ += 6;
                        cp = 0x10000u + (((cp - 0xD800u) << 10) | (lo - 0xDC00u));
                    } else if (cp >= 0xDC00u && cp <= 0xDFFFu) {
                        throw std::runtime_error("Unpaired low surrogate");
                    }
                    appendUtf8(out, cp);
                    break;
                }
                default: throw std::runtime_error("Invalid escape");
            }
        }
        throw std::runtime_error("Unterminated string");
    }
    std::int64_t parseInt64() {
        ws();
        const char* start = p_;
        if (p_ < end_ && *p_ == '-') ++p_;
        if (p_ >= end_ || *p_ < '0' || *p_ > '9') throw std::runtime_error("Invalid integer");
        if (*p_ == '0') {
            ++p_;
            if (p_ < end_ && *p_ >= '0' && *p_ <= '9') throw std::runtime_error("Leading zero");
        } else {
            while (p_ < end_ && *p_ >= '0' && *p_ <= '9') ++p_;
        }
        if (p_ < end_ && (*p_ == '.' || *p_ == 'e' || *p_ == 'E')) throw std::runtime_error("Expected integer");
        std::int64_t val = 0;
        auto [ptr, ec] = std::from_chars(start, p_, val);
        if (ec != std::errc{} || ptr != p_) throw std::runtime_error("Integer overflow");
        return val;
    }
    void skipValue() {
        const char c = peek();
        if (c == '"') { (void)parseString(); return; }
        if (c == '{') {
            ++p_;
            if (peek() == '}') { ++p_; return; }
            for (;;) {
                (void)parseString();
                expect(':');
                skipValue();
                char sep = peek();
                if (sep == '}') { ++p_; return; }
                if (sep != ',') throw std::runtime_error("Expected ',' or '}'");
                ++p_;
            }
        }
        if (c == '[') {
            ++p_;
            if (peek() == ']') { ++p_; return; }
            for (;;) {
                skipValue();
                char sep = peek();
                if (sep == ']') { ++p_; return; }
                if (sep != ',') throw std::runtime_error("Expected ',' or ']'");
                ++p_;
            }
        }
        if (c == 't' && end_ - p_ >= 4 && std::memcmp(p_, "true", 4) == 0) { p_ += 4; return; }
        if (c == 'f' && end_ - p_ >= 5 && std::memcmp(p_, "false", 5) == 0) { p_ += 5; return; }
        if (c == 'n' && end_ - p_ >= 4 && std::memcmp(p_, "null", 4) == 0) { p_ += 4; return; }
        if (c == '-' || (c >= '0' && c <= '9')) {
            if (*p_ == '-') ++p_;
            if (p_ >= end_ || *p_ < '0' || *p_ > '9') throw std::runtime_error("Invalid number");
            if (*p_ == '0') {
                ++p_;
                if (p_ < end_ && *p_ >= '0' && *p_ <= '9') throw std::runtime_error("Leading zero");
            } else {
                while (p_ < end_ && *p_ >= '0' && *p_ <= '9') ++p_;
            }
            if (p_ < end_ && *p_ == '.') {
                ++p_;
                if (p_ >= end_ || *p_ < '0' || *p_ > '9') throw std::runtime_error("Invalid fraction");
                while (p_ < end_ && *p_ >= '0' && *p_ <= '9') ++p_;
            }
            if (p_ < end_ && (*p_ == 'e' || *p_ == 'E')) {
                ++p_;
                if (p_ < end_ && (*p_ == '+' || *p_ == '-')) ++p_;
                if (p_ >= end_ || *p_ < '0' || *p_ > '9') throw std::runtime_error("Invalid exponent");
                while (p_ < end_ && *p_ >= '0' && *p_ <= '9') ++p_;
            }
            return;
        }
        throw std::runtime_error("Invalid JSON value");
    }
};

void appendJsonString(std::string& out, const std::string& s) {
    out.push_back('"');
    for (unsigned char ch : s) {
        switch (ch) {
            case '"': out.append("\\\""); break;
            case '\\': out.append("\\\\"); break;
            case '\b': out.append("\\b"); break;
            case '\f': out.append("\\f"); break;
            case '\n': out.append("\\n"); break;
            case '\r': out.append("\\r"); break;
            case '\t': out.append("\\t"); break;
            default:
                if (ch < 0x20) {
                    char buf[7];
                    static constexpr char hex[] = "0123456789abcdef";
                    buf[0] = '\\'; buf[1] = 'u'; buf[2] = '0'; buf[3] = '0';
                    buf[4] = hex[(ch >> 4) & 0xF]; buf[5] = hex[ch & 0xF]; buf[6] = '\0';
                    out.append(buf, 6);
                } else {
                    out.push_back(static_cast<char>(ch));
                }
        }
    }
    out.push_back('"');
}

template <typename Int>
void appendInt(std::string& out, Int val) {
    char buf[32];
    auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), val);
    out.append(buf, static_cast<std::size_t>(ptr - buf));
}

struct TiledLineBucket {
    double ox = 0.0, oy = 0.0;
    double w = 0.0, s = 0.0, e = 0.0, n = 0.0;
    double mercator[4]{};
    std::uint64_t offset = 0;
    std::uint32_t count = 0;
};

std::vector<TiledLineBucket> parseTiledLineIndex(const std::filesystem::path& jsonPath, const char* arrayKey) {
    std::vector<TiledLineBucket> out;
    std::ifstream f(jsonPath);
    if (!f) return out;
    std::string text((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    const std::string needle = std::string("\"") + arrayKey + "\":[";
    auto pos = text.find(needle);
    if (pos == std::string::npos) return out;
    pos += needle.size();
    while (pos < text.size()) {
        while (pos < text.size() && (text[pos] == ' ' || text[pos] == ',' || text[pos] == '\n' || text[pos] == '\r')) ++pos;
        if (pos >= text.size() || text[pos] == ']') break;
        if (text[pos] != '{') break;
        auto endObj = text.find('}', pos);
        if (endObj == std::string::npos) break;
        const std::string obj = text.substr(pos, endObj - pos + 1);
        pos = endObj + 1;
        TiledLineBucket b;
        auto readNums = [&](const char* k, double* dst, int nVals) -> bool {
            auto kp = obj.find(std::string("\"") + k + "\":");
            if (kp == std::string::npos) return false;
            auto ap = obj.find('[', kp);
            if (ap == std::string::npos) return false;
            const char* p = obj.c_str() + ap + 1;
            for (int i = 0; i < nVals; ++i) {
                char* endp = nullptr;
                dst[i] = std::strtod(p, &endp);
                if (endp == p) return false;
                p = (*endp == ',') ? endp + 1 : endp;
            }
            return true;
        };
        auto readU64 = [&](const char* k) -> std::uint64_t {
            auto kp = obj.find(std::string("\"") + k + "\":");
            if (kp == std::string::npos) return 0;
            kp = obj.find(':', kp);
            return kp == std::string::npos ? 0 : std::strtoull(obj.c_str() + kp + 1, nullptr, 10);
        };
        double org[2]{}, bnd[4]{};
        if (readNums("origin", org, 2) && readNums("bounds", bnd, 4)) {
            b.ox = org[0]; b.oy = org[1];
            b.w = bnd[0]; b.s = bnd[1]; b.e = bnd[2]; b.n = bnd[3];
            readNums("mercatorBounds", b.mercator, 4);
            b.offset = readU64("offset");
            b.count = static_cast<std::uint32_t>(readU64("count"));
            if (b.count > 0) out.push_back(b);
        }
    }
    return out;
}

constexpr int biomeWidth = 128, biomeHeight = 64;
constexpr std::size_t overviewFloats = std::size_t(2048) * 1024 * 4;

std::vector<float> loadOverview(const std::filesystem::path& dataRoot) {
    const auto disp = nomos::displayRoot(dataRoot);
    auto path = disp / "overview.bin";
    if (!std::filesystem::exists(path)) {
        path = disp / "tiles" / "overview.bin";
    }
    if (!std::filesystem::exists(path)) {
        const auto h = dataRoot / L"高度场";
        const auto idx = h / "tiles" / "index.json";
        if (std::filesystem::exists(idx)) {
            std::ifstream jf(idx);
            std::string txt((std::istreambuf_iterator<char>(jf)), std::istreambuf_iterator<char>());
            auto pos = txt.find("\"revision\":\"");
            if (pos != std::string::npos) {
                pos += 12;
                auto end = txt.find('"', pos);
                if (end != std::string::npos) {
                    const auto revPath = h / "tiles" / txt.substr(pos, end - pos) / "overview.bin";
                    if (std::filesystem::exists(revPath)) path = revPath;
                }
            }
        }
    }
    std::ifstream in(path, std::ios::binary | std::ios::ate);
    if (!in || static_cast<std::size_t>(in.tellg()) != overviewFloats * sizeof(float)) return {};
    std::vector<float> buf(overviewFloats);
    in.seekg(0);
    if (!in.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(overviewFloats * sizeof(float)))) return {};
    return buf;
}

float regionalLandscape(const std::vector<std::uint8_t>& atlas, double u, double v) {
    const double x = (u - std::floor(u)) * biomeWidth - .5;
    const double y = std::clamp(v * biomeHeight - .5, 0., double(biomeHeight - 1));
    const int col = int(std::floor(x)), row = int(y);
    const float fx = float(x - col), fy = float(y - row);
    const auto at = [&](int c, int r) {
        return atlas[r * biomeWidth + (c + biomeWidth) % biomeWidth] / 255.f;
    };
    const int next = std::min(row + 1, biomeHeight - 1);
    return (at(col, row) * (1 - fx) + at(col + 1, row) * fx) * (1 - fy)
         + (at(col, next) * (1 - fx) + at(col + 1, next) * fx) * fy;
}

class BattleFieldEngine {
    std::filesystem::path dataRoot_;
    std::vector<float> overview_;
    std::vector<std::uint8_t> landscape_;

    void ensureLandscape() {
        if (!landscape_.empty()) return;
        overview_ = loadOverview(dataRoot_);
        landscape_.assign(biomeWidth * biomeHeight, 0);
        if (overview_.empty()) return;
        for (int row = 0; row < biomeHeight; ++row) {
            for (int col = 0; col < biomeWidth; ++col) {
                float sum = 0;
                int count = 0;
                for (int y = row * 16; y < (row + 1) * 16; ++y) {
                    for (int x = col * 16; x < (col + 1) * 16; ++x) {
                        const auto* pixel = &overview_[(std::size_t(y) * 2048 + x) * 4];
                        const float axis = pixel[1];
                        if (!(pixel[2] > 0) || !(axis >= 0 && axis <= 1)) continue;
                        const float dry = .18f * std::max(0.f, 1.f - axis / .15f);
                        const float grass = .035f * std::max(0.f, 1.f - std::abs(axis - .4f) / .1f);
                        const float forest = .14f * std::max(0.f, (axis - .65f) / .35f);
                        sum += dry + grass + forest;
                        ++count;
                    }
                }
                if (count) landscape_[row * biomeWidth + col] = static_cast<std::uint8_t>(std::lround(255.f * sum / count));
            }
        }
    }

    std::string computeFrontlineGrid(double x0, double y0, double x1, double y1,
                                     std::uint32_t w, std::uint32_t h, const std::string& traffic, bool useLandscape) {
        static const std::vector<TiledLineBucket> waterTiles = parseTiledLineIndex(dataRoot_ / L"水系场" / "water-lines.json", "tiles");
        static const std::vector<TiledLineBucket> waterOverviewTiles = parseTiledLineIndex(dataRoot_ / L"水系场" / "water-lines.json", "overviewTiles");
        static const std::vector<TiledLineBucket> divideTiles = parseTiledLineIndex(dataRoot_ / L"高度场" / "global-divides.json", "tiles");
        static const std::vector<TiledLineBucket> divideOverviewTiles = parseTiledLineIndex(dataRoot_ / L"高度场" / "global-divides.json", "overviewTiles");

        constexpr int GW = 32768, GH = 16384, GTILE = 256;
        constexpr double R = 6378137.0, PI = 3.14159265358979323846;

        const double lonMin = (x0 / R) * (180.0 / PI) - 0.1;
        const double lonMax = (x1 / R) * (180.0 / PI) + 0.1;
        const double latMin = (2.0 * std::atan(std::exp(y0 / R)) - PI * 0.5) * (180.0 / PI) - 0.1;
        const double latMax = (2.0 * std::atan(std::exp(y1 / R)) - PI * 0.5) * (180.0 / PI) + 0.1;
        const bool useOverview = (lonMax - lonMin) > 65.0;

        std::unordered_map<std::uint64_t, std::vector<float>> hCache;
        std::unordered_map<std::uint64_t, std::vector<float>> eCache;
        auto sampleOverview = [&](double wx, double wy, int chan) -> float {
            if (overview_.empty()) return 0.0f;
            const double lon = wx / (2.0 * PI * R) + 0.5;
            const double gx = (lon - std::floor(lon)) * 2048.0 - 0.5;
            const double gy = std::clamp((0.5 - std::atan(std::sinh(wy / R)) / PI) * 1024.0 - 0.5, 0.0, 1023.0);
            const int col = (int(std::llround(gx)) % 2048 + 2048) % 2048;
            const int row = std::clamp(int(std::llround(gy)), 0, 1023);
            return overview_[(static_cast<std::size_t>(row) * 2048 + col) * 4 + chan];
        };
        auto readTileVal = [&](std::unordered_map<std::uint64_t, std::vector<float>>& cache, const char* fieldName, int col, int row) -> float {
            col = (col % GW + GW) % GW;
            row = std::clamp(row, 0, GH - 1);
            const int tx = col / GTILE, ty = row / GTILE;
            const std::uint64_t key = (static_cast<std::uint64_t>(ty) << 16) | static_cast<std::uint64_t>(tx);
            auto it = cache.find(key);
            if (it == cache.end()) {
                std::vector<float> buf(GTILE * GTILE, 0.0f);
                const wchar_t* folder = fieldName[0] == 'h' ? L"高度场" : L"经济场";
                if (!nomos::readRasterTile(dataRoot_ / folder, ty, tx, GW / GTILE, buf.data(), buf.size())) {
                    std::fill(buf.begin(), buf.end(), 0.0f);
                }
                it = cache.emplace(key, std::move(buf)).first;
            }
            const float v = it->second[static_cast<std::size_t>(row % GTILE) * GTILE + (col % GTILE)];
            return std::isfinite(v) ? v : 0.0f;
        };
        auto sampleGlobalTile = [&](std::unordered_map<std::uint64_t, std::vector<float>>& cache, const char* fieldName, double wx, double wy) -> float {
            if (useOverview && !overview_.empty()) {
                return sampleOverview(wx, wy, fieldName[0] == 'h' ? 0 : 3);
            }
            const double lon = wx / (2.0 * PI * R) + 0.5;
            const double gx = (lon - std::floor(lon)) * GW - 0.5;
            const double gy = std::clamp((0.5 - std::atan(std::sinh(wy / R)) / PI) * GH - 0.5, 0.0, double(GH - 1));
            const int c0 = int(std::floor(gx)), r0 = int(std::floor(gy));
            const float fx = static_cast<float>(gx - c0), fy = static_cast<float>(gy - r0);
            const float v00 = readTileVal(cache, fieldName, c0, r0);
            const float v10 = readTileVal(cache, fieldName, c0 + 1, r0);
            const float v01 = readTileVal(cache, fieldName, c0, r0 + 1);
            const float v11 = readTileVal(cache, fieldName, c0 + 1, r0 + 1);
            return (v00 * (1.0f - fx) + v10 * fx) * (1.0f - fy) + (v01 * (1.0f - fx) + v11 * fx) * fy;
        };

        const std::size_t nCells = static_cast<std::size_t>(w) * h;
        std::vector<float> demGrid(nCells, 0.0f);
        std::vector<float> econGrid(nCells, 0.0f);
        std::vector<float> waterTerm(nCells, 0.0f);
        std::vector<float> divideTerm(nCells, 0.0f);
        std::vector<float> trafficTerm(traffic.empty() ? 0 : nCells, 0.0f);

        const double dx = (x1 - x0) / std::max(1u, w - 1);
        const double dy = (y1 - y0) / std::max(1u, h - 1);
        for (std::uint32_t row = 0; row < h; ++row) {
            const double wy = y1 - row * dy;
            for (std::uint32_t col = 0; col < w; ++col) {
                const double wx = x0 + col * dx;
                const float hv = sampleGlobalTile(hCache, "height", wx, wy);
                const float ev = sampleGlobalTile(eCache, "economy", wx, wy);
                const std::size_t idx = static_cast<std::size_t>(row) * w + col;
                demGrid[idx] = std::isfinite(hv) ? hv : 0.0f;
                econGrid[idx] = std::isfinite(ev) ? ev : 0.0f;
            }
        }

        enum class LineEvidence { Divide, Water, Traffic };
        auto splatTiled = [&](const std::filesystem::path& binPath, const std::vector<TiledLineBucket>& tiles, LineEvidence kind) {
            const bool isTraffic = kind == LineEvidence::Traffic, isWater = kind == LineEvidence::Water;
            std::ifstream bf(binPath, std::ios::binary);
            if (!bf) {
                if (isTraffic) throw std::runtime_error("Requested transport data is unavailable");
                return;
            }
            auto& dst = isTraffic ? trafficTerm : isWater ? waterTerm : divideTerm;
            std::vector<float> segBuf;
            for (const auto& t : tiles) {
                double shift = 0.0;
                if (isTraffic) {
                    const double world = 2.0 * PI * R;
                    const double pad = std::max({dx, dy, 45000.0});
                    shift = world * std::round((x0 + x1 - t.mercator[0] - t.mercator[2]) / (2.0 * world));
                    if (t.mercator[2] + shift + pad < x0 || t.mercator[0] + shift - pad > x1 ||
                        t.mercator[3] + pad < y0 || t.mercator[1] - pad > y1) continue;
                } else if (t.e < lonMin || t.w > lonMax || t.n < latMin || t.s > latMax) continue;
                segBuf.resize(static_cast<std::size_t>(t.count) * 6);
                bf.seekg(static_cast<std::streamoff>(t.offset) * 24);
                bf.read(reinterpret_cast<char*>(segBuf.data()), static_cast<std::streamsize>(segBuf.size() * 4));
                if (!bf) {
                    if (isTraffic) throw std::runtime_error("Truncated transport data");
                    bf.clear(); continue;
                }
                for (std::uint32_t i = 0; i < t.count; ++i) {
                    const float* s = &segBuf[static_cast<std::size_t>(i) * 6];
                    const double ax = t.ox + s[0] + shift, ay = t.oy + s[1];
                    const double bx = t.ox + s[2] + shift, by = t.oy + s[3];
                    const double sMinX = std::min(ax, bx), sMaxX = std::max(ax, bx);
                    const double sMinY = std::min(ay, by), sMaxY = std::max(ay, by);
                    float weight = 0.36f, sigma = 1050.0f;
                    if (isTraffic) {
                        const double scale = std::cosh(0.5 * (ay + by) / R);
                        const double width = 0.5 * (s[4] + s[5]) / scale;
                        weight = static_cast<float>(std::clamp(0.20 + 0.05 * (width - 4.0), 0.20, 0.70));
                        sigma = static_cast<float>((600.0 + 30.0 * width) * scale);
                    } else if (isWater) {
                        const double yMid = 0.5 * (ay + by);
                        const double gw = (s[4] + s[5]) / std::cosh(std::clamp(yMid / R, -3.0, 3.0));
                        if (gw <= 0.0) { weight = 0.34f; sigma = 1100.0f; }
                        else if (gw < 15.0) { weight = 0.28f; sigma = 950.0f; }
                        else if (gw < 60.0) { weight = 0.38f; sigma = 1250.0f; }
                        else if (gw < 200.0) { weight = 0.46f; sigma = 1800.0f; }
                        else { weight = 0.56f; sigma = 2400.0f; }
                    }
                    const double spacing = isTraffic ? std::max(dx, dy) : dx;
                    const double pad = std::max(spacing, 3.0 * sigma);
                    if (sMaxX + pad < x0 || sMinX - pad > x1 || sMaxY + pad < y0 || sMinY - pad > y1) continue;
                    const int c0 = std::max(0, static_cast<int>(std::floor((sMinX - pad - x0) / dx)));
                    const int c1 = std::min(static_cast<int>(w) - 1, static_cast<int>(std::ceil((sMaxX + pad - x0) / dx)));
                    const int r0 = std::max(0, static_cast<int>(std::floor((y1 - (sMaxY + pad)) / dy)));
                    const int r1 = std::min(static_cast<int>(h) - 1, static_cast<int>(std::ceil((y1 - (sMinY - pad)) / dy)));
                    const double vx = bx - ax, vy = by - ay, len2 = vx * vx + vy * vy;
                    const float effSigma = static_cast<float>(std::max(double(sigma), 0.6 * spacing));
                    const float inv2s2 = -0.5f / (effSigma * effSigma);
                    for (int row = r0; row <= r1; ++row) {
                        const double py = y1 - row * dy;
                        for (int col = c0; col <= c1; ++col) {
                            const double px = x0 + col * dx;
                            const double u = len2 > 1e-8 ? std::clamp(((px - ax) * vx + (py - ay) * vy) / len2, 0.0, 1.0) : 0.0;
                            const double ddx = px - (ax + u * vx), ddy = py - (ay + u * vy);
                            const float d2 = static_cast<float>(ddx * ddx + ddy * ddy);
                            if (d2 > static_cast<float>(pad * pad)) continue;
                            const float val = weight * std::exp(d2 * inv2s2);
                            const std::size_t idx = static_cast<std::size_t>(row) * w + col;
                            if (val > dst[idx]) dst[idx] = val;
                        }
                    }
                }
            }
        };

        splatTiled(dataRoot_ / L"水系场" / "water-lines.bin", useOverview && !waterOverviewTiles.empty() ? waterOverviewTiles : waterTiles, LineEvidence::Water);
        splatTiled(dataRoot_ / L"高度场" / "global-divides.bin", useOverview && !divideOverviewTiles.empty() ? divideOverviewTiles : divideTiles, LineEvidence::Divide);
        if (!traffic.empty()) {
            const auto folder = dataRoot_ / L"交通场";
            const auto stem = "transport-" + traffic;
            const bool coarse = useOverview || std::max(dx, dy) > 4000.0;
            auto tiles = coarse ? parseTiledLineIndex(folder / (stem + ".json"), "overviewTiles") : std::vector<TiledLineBucket>{};
            if (tiles.empty()) tiles = parseTiledLineIndex(folder / (stem + ".json"), "tiles");
            if (tiles.empty()) throw std::runtime_error("Requested transport index is unavailable");
            splatTiled(folder / (stem + ".bin"), tiles, LineEvidence::Traffic);
        }

        std::string body(nCells * 4, '\0');
        const double stepX = std::max(dx, 1223.0), stepY = std::max(dy, 1223.0);
        for (std::uint32_t row = 0; row < h; ++row) {
            const std::uint32_t rm = row > 0 ? row - 1 : 0, rp = row + 1 < h ? row + 1 : h - 1;
            const double wy = y1 - row * dy;
            const double v = .5 - std::atan(std::sinh(wy / R)) / PI;
            for (std::uint32_t col = 0; col < w; ++col) {
                const std::uint32_t cm = col > 0 ? col - 1 : 0, cp = col + 1 < w ? col + 1 : w - 1;
                const std::size_t idx = static_cast<std::size_t>(row) * w + col;
                const float hv = demGrid[idx];
                const float landM = hv > 0.0f ? 1.0f : 0.0f;
                const double gx = (demGrid[static_cast<std::size_t>(row) * w + cp] - demGrid[static_cast<std::size_t>(row) * w + cm]) / ((cp - cm) * stepX);
                const double gy = (demGrid[static_cast<std::size_t>(rm) * w + col] - demGrid[static_cast<std::size_t>(rp) * w + col]) / ((rp - rm) * stepY);
                const float slope = static_cast<float>(std::hypot(gx, gy));
                const float hAvg = 0.25f * (
                    demGrid[static_cast<std::size_t>(row) * w + cp] +
                    demGrid[static_cast<std::size_t>(row) * w + cm] +
                    demGrid[static_cast<std::size_t>(rm) * w + col] +
                    demGrid[static_cast<std::size_t>(rp) * w + col]
                );
                const float ridge = std::clamp((hv - hAvg) / 45.0f, 0.0f, 1.0f);
                const float elevTerm = std::clamp((hv - 120.0f) / 1800.0f, 0.0f, 1.0f);
                const float slopeTerm = 1.0f - std::exp(-slope / 0.045f);
                const float tTerm = 0.34f * landM * std::clamp(0.45f * ridge + 0.35f * slopeTerm + 0.20f * elevTerm, 0.0f, 1.0f);
                const float dHeight = landM * std::clamp(hv / 1200.0f, 0.50f, 1.0f);
                const float dTerm = (divideTerm[idx] * 0.90f) * dHeight;
                const float wTerm = waterTerm[idx];
                const float econTerm = 0.46f * landM * std::pow(std::clamp(econGrid[idx] / 0.55f, 0.0f, 1.0f), 0.72f);
                const double wx = x0 + col * dx;
                const float biome = useLandscape && sampleOverview(wx, wy, 2) > 0 ? regionalLandscape(landscape_, wx / (2 * PI * R) + .5, v) : 0.f;
                const float mixed = std::clamp(1.0f - (1.0f - tTerm) * (1.0f - dTerm) * (1.0f - wTerm) * (1.0f - econTerm) * (1.f - biome), 0.0f, 0.85f);
                const float resistance = traffic.empty() ? mixed : mixed * (1.0f - trafficTerm[idx]);
                std::memcpy(body.data() + idx * 4, &resistance, 4);
            }
        }
        return body;
    }

public:
    explicit BattleFieldEngine(std::filesystem::path dataRoot) : dataRoot_(std::move(dataRoot)) {}

    Result execute(const std::string& operation, const Parameters& params) {
        if (operation == "frontline.landscape") {
            ensureLandscape();
            return {Outcome::Success, Encoding::Binary, std::string(landscape_.begin(), landscape_.end()), {}};
        }
        if (operation == "frontline.grid") {
            const double x0 = number(params, "x0", -1e7, -2.1e7, 2.1e7);
            const double y0 = number(params, "y0", -1e7, -2.1e7, 2.1e7);
            const double x1 = number(params, "x1", 1e7, -2.1e7, 2.1e7);
            const double y1 = number(params, "y1", 1e7, -2.1e7, 2.1e7);
            const auto w = static_cast<std::uint32_t>(number(params, "width", 256, 8, 512));
            const auto h = static_cast<std::uint32_t>(number(params, "height", 256, 8, 512));
            if (x1 <= x0 || y1 <= y0) throw std::invalid_argument("Invalid bounds");
            const auto pinned = params.find("traffic");
            const std::string traffic = pinned == params.end() ? "" : pinned->second;
            if (pinned != params.end() && (traffic.size() != 64 || traffic.find_first_not_of("0123456789abcdef") != std::string::npos)) {
                throw std::invalid_argument("Invalid transport revision");
            }
            const auto model = params.find("landscape");
            if (model != params.end() && model->second != "0" && model->second != "1") {
                throw std::invalid_argument("Invalid landscape model");
            }
            ensureLandscape();
            return {
                Outcome::Success,
                Encoding::Binary,
                computeFrontlineGrid(x0, y0, x1, y1, w, h, traffic, model == params.end() || model->second == "1"),
                {},
            };
        }
        return {Outcome::InvalidInput, Encoding::Text, "Unsupported battle field op: " + operation, {}};
    }
};
} // namespace

int main(int argc, char** argv) {
    if (argc != 2) { std::cerr << "Usage: NomosBattleField data-root\n"; return 2; }
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    BattleFieldEngine engine(std::filesystem::u8path(argv[1]));
    std::string text;
    std::string response;
    text.reserve(4096);
    response.reserve(4096);
    try {
        for (;;) {
            std::uint32_t size = 0;
            if (!readExact(reinterpret_cast<char*>(&size), 4)) {
                if (std::cin.eof() && std::cin.gcount() == 0) return 0;
                throw std::runtime_error("Truncated frame");
            }
            if (!size || size > maxHeader) throw std::runtime_error("Invalid frame length");
            text.resize(size);
            if (!readExact(text.data(), size)) throw std::runtime_error("Truncated header");

            JsonReader reader(text.data(), text.size());
            reader.expectChar('{');
            bool hasVersion = false, hasId = false, hasOp = false, opValid = false, hasParams = false, paramsValid = false;
            std::int64_t version = 0, id = 0, payloadBytes = 0;
            std::string operation;
            Parameters params;

            if (reader.nextType() != '}') {
                for (;;) {
                    std::string key = reader.parseString();
                    reader.expectChar(':');
                    if (key == "version") { version = reader.parseInt64(); hasVersion = true; }
                    else if (key == "payloadBytes") { payloadBytes = reader.parseInt64(); }
                    else if (key == "id") { id = reader.parseInt64(); hasId = true; }
                    else if (key == "operation") {
                        hasOp = true;
                        if (reader.nextType() == '"') { operation = reader.parseString(); opValid = true; }
                        else { reader.skipValue(); }
                    } else if (key == "params") {
                        hasParams = true;
                        if (reader.nextType() == '{') {
                            reader.expectChar('{');
                            paramsValid = true;
                            if (reader.nextType() != '}') {
                                for (;;) {
                                    std::string pk = reader.parseString();
                                    reader.expectChar(':');
                                    if (reader.nextType() == '"') params.emplace(std::move(pk), reader.parseString());
                                    else { paramsValid = false; reader.skipValue(); }
                                    const char sep = reader.nextType();
                                    if (sep == '}') { reader.expectChar('}'); break; }
                                    if (sep != ',') throw std::runtime_error("Expected ',' or '}'");
                                    reader.expectChar(',');
                                }
                            } else {
                                reader.expectChar('}');
                            }
                        } else {
                            reader.skipValue();
                        }
                    } else {
                        reader.skipValue();
                    }
                    const char sep = reader.nextType();
                    if (sep == '}') { reader.expectChar('}'); break; }
                    if (sep != ',') throw std::runtime_error("Expected ',' or '}'");
                    reader.expectChar(',');
                }
            } else {
                reader.expectChar('}');
            }
            if (!reader.atEnd()) throw std::runtime_error("Trailing data in JSON");
            if (!hasVersion || version != 1 || payloadBytes != 0) throw std::runtime_error("Unsupported protocol");
            if (!hasId) throw std::runtime_error("Missing request id");

            Result r;
            try {
                if (!hasOp || !opValid || !hasParams || !paramsValid) throw std::runtime_error("Invalid request parameters");
                if (operation == "ping") r.body = "{\"ready\":true}";
                else r = engine.execute(operation, params);
            } catch (const std::exception& e) {
                r = {Outcome::InvalidInput, Encoding::Text, e.what(), {}};
            }
            if (r.body.size() > maxPayload) {
                r = {Outcome::CapacityExceeded, Encoding::Text, "Result exceeds IPC budget", {}};
            }

            response.clear();
            response.append("{\"version\":1,\"id\":");
            appendInt(response, id);
            response.append(",\"outcome\":");
            appendInt(response, static_cast<int>(r.outcome));
            response.append(",\"encoding\":");
            appendInt(response, static_cast<int>(r.encoding));
            response.append(",\"metadata\":{");
            bool first = true;
            for (const auto& kv : r.metadata) {
                if (!first) response.push_back(',');
                first = false;
                appendJsonString(response, kv.first);
                response.push_back(':');
                appendJsonString(response, kv.second);
            }
            response.append("},\"payloadBytes\":");
            appendInt(response, r.body.size());
            response.push_back('}');

            size = static_cast<std::uint32_t>(response.size());
            std::cout.write(reinterpret_cast<const char*>(&size), 4);
            std::cout.write(response.data(), static_cast<std::streamsize>(size));
            if (!r.body.empty()) std::cout.write(r.body.data(), static_cast<std::streamsize>(r.body.size()));
            std::cout.flush();
            if (!std::cout) return 3;
        }
    } catch (const std::exception& e) {
        std::cerr << "IPC: " << e.what() << '\n';
        return 3;
    }
}
