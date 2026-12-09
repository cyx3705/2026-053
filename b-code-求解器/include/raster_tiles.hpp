#pragma once
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <map>
#include <string>

namespace nomos {
inline std::filesystem::path displayRoot(const std::filesystem::path& dataRoot) {
    const auto shared = dataRoot / L"共享显示";
    return std::filesystem::exists(shared / "display.json") ? shared : dataRoot / L"高度场";
}

inline bool readRasterTile(const std::filesystem::path& directory, int row, int col, int columns,
                           float* output, std::size_t floats, const char* filename = "tiles.bin") {
    if (row < 0 || row >= columns / 2 || col < 0 || col >= columns) return false;
    const auto bytes = static_cast<std::streamsize>(floats * sizeof(float));
    const auto path = directory / filename;
    // Independent stream positions for parallel queries. Data packages are replaced offline.
    thread_local std::map<std::filesystem::path, std::ifstream> packs;
    auto it = packs.find(path);
    if (it == packs.end()) {
        std::ifstream pack(path, std::ios::binary | std::ios::ate);
        if (!pack) {
            if (std::filesystem::exists(path)) return false;
            if (std::filesystem::is_directory(directory / "fields"))
                return readRasterTile(directory / "fields", row, col, columns, output, floats);
            const auto loose = directory / (std::to_string(row) + "-" + std::to_string(col) + ".bin");
            std::ifstream tile(loose, std::ios::binary | std::ios::ate);
            if (!tile || tile.tellg() != bytes) return false;
            tile.seekg(0);
            return static_cast<bool>(tile.read(reinterpret_cast<char*>(output), bytes));
        }
        if (pack.tellg() != bytes * columns * (columns / 2)) return false;
        if (packs.size() >= 8) packs.clear();
        it = packs.emplace(path, std::move(pack)).first;
    }
    auto& pack = it->second;
    pack.clear();
    pack.seekg((static_cast<std::streamoff>(row) * columns + col) * bytes);
    return static_cast<bool>(pack.read(reinterpret_cast<char*>(output), bytes));
}
}
