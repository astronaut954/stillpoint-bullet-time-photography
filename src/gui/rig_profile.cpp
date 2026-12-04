#include "rig_profile.h"

#include "json_lite.h"

#include <algorithm>
#include <fstream>
#include <sstream>

namespace RigProfile
{
    namespace fs = std::filesystem;

    fs::path Root(const fs::path& appData) { return appData / "rig-profiles"; }

    bool ValidName(const std::string& name)
    {
        if (name.empty() || name.size() > 80 || name[0] == '.' || name.back() == ' ' || name.back() == '.') return false;
        for (const char c : name)
            if (c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|' || static_cast<unsigned char>(c) < 0x20)
                return false;
        return true;
    }

    std::vector<std::string> Names(const fs::path& root)
    {
        std::vector<std::string> out;
        std::error_code ec;
        for (fs::directory_iterator it(root, ec), end; !ec && it != end; it.increment(ec))
            if (it->is_directory(ec) && fs::exists(it->path() / "profile.json", ec))
                out.push_back(it->path().filename().string());
        std::sort(out.begin(), out.end());
        return out;
    }

    bool Exists(const fs::path& root, const std::string& name)
    {
        std::error_code ec;
        return ValidName(name) && fs::exists(root / fs::path(name) / "profile.json", ec);
    }

    Profile Load(const fs::path& root, const std::string& name)
    {
        Profile p;
        p.name = name;
        if (!Exists(root, name)) return p;
        const fs::path folder = root / fs::path(name);
        p.state = Rig::Load(folder / "rig.json");
        std::ifstream in(folder / "profile.json", std::ios::binary);
        std::stringstream text;
        text << in.rdbuf();
        bool ok = false;
        const JsonLite::Value meta = JsonLite::Parse(text.str(), &ok);
        if (!ok) return p;
        const auto part = [&](const char* key, bool& has, std::string& at)
        {
            const JsonLite::Value v = meta.get(key);
            has = v.isObject();
            at = v.get("savedAt").asString();
        };
        part("order", p.hasOrder, p.orderAt);
        part("settings", p.hasSettings, p.settingsAt);
        part("alignment", p.hasAlignment, p.alignmentAt);
        return p;
    }

    bool Save(const fs::path& root, const Profile& profile)
    {
        if (!ValidName(profile.name)) return false;
        const fs::path folder = root / fs::path(profile.name);
        std::error_code ec;
        fs::create_directories(folder, ec);
        // O que o perfil não tem não fica no arquivo
        Rig::State state = profile.state;
        state.panel.clear();
        if (!profile.hasOrder) state.order.clear();
        if (!profile.hasSettings)
            for (auto& [serial, cam] : state.cameras) cam.settings.clear();
        if (!profile.hasAlignment) { state.alignment.clear(); state.alignMarks.clear(); }
        if (!profile.hasOrder && !profile.hasSettings) state.cameras.clear();
        if (!Rig::Save(folder / "rig.json", state)) return false;
        JsonLite::Value meta = JsonLite::Value::NewObject();
        meta.set("stillpoint", "rig-profile");
        meta.set("version", 1);
        const auto part = [&](const char* key, bool has, const std::string& at)
        {
            if (!has) return;
            JsonLite::Value v = JsonLite::Value::NewObject();
            v.set("savedAt", at);
            meta.set(key, v);
        };
        part("order", profile.hasOrder, profile.orderAt);
        part("settings", profile.hasSettings, profile.settingsAt);
        part("alignment", profile.hasAlignment, profile.alignmentAt);
        const fs::path temp = folder / "profile.json.tmp";
        {
            std::ofstream out(temp, std::ios::binary | std::ios::trunc);
            if (!out) return false;
            out << JsonLite::Stringify(meta);
        }
        fs::rename(temp, folder / "profile.json", ec);
        return !ec;
    }

    bool Remove(const fs::path& root, const std::string& name)
    {
        if (!Exists(root, name)) return false;
        std::error_code ec;
        fs::remove_all(root / fs::path(name), ec);
        return !ec;
    }

    bool Rename(const fs::path& root, const std::string& from, const std::string& to)
    {
        if (!Exists(root, from) || !ValidName(to) || Exists(root, to)) return false;
        std::error_code ec;
        fs::rename(root / fs::path(from), root / fs::path(to), ec);
        return !ec;
    }

    void CopyPart(const std::string& part, const Rig::State& from, Rig::State& to)
    {
        if (part == "order")
        {
            to.order = from.order;
            // (a ordem precisa saber quem é cada câmera: nome e modelo vão junto, sem mexer nas configurações)
            for (const auto& [serial, cam] : from.cameras)
            {
                Rig::Camera& c = to.cameras[serial];
                c.serial = serial; c.name = cam.name; c.model = cam.model; c.order = cam.order;
            }
        }
        else if (part == "settings")
        {
            for (const auto& [serial, cam] : from.cameras)
            {
                if (cam.settings.empty()) continue;
                Rig::Camera& c = to.cameras[serial];
                c.serial = serial;
                if (c.name.empty()) { c.name = cam.name; c.model = cam.model; c.order = cam.order; }
                c.settings = cam.settings;
            }
        }
        else if (part == "alignment")
        {
            to.alignment = from.alignment;
            to.alignMarks = from.alignMarks;
        }
    }

    void ClearPart(const std::string& part, Rig::State& state)
    {
        if (part == "order") state.order.clear();
        else if (part == "settings") { for (auto& [serial, cam] : state.cameras) cam.settings.clear(); }
        else if (part == "alignment") { state.alignment.clear(); state.alignMarks.clear(); }
    }

    bool PartExists(const std::string& part, const Rig::State& state)
    {
        if (part == "order") return !state.order.empty();
        if (part == "settings")
            return std::any_of(state.cameras.begin(), state.cameras.end(), [](const auto& c) { return !c.second.settings.empty(); });
        return !state.alignment.empty();
    }

    std::string PartStatus(const std::string& part, const Profile& profile, const Rig::State& project, std::string* why)
    {
        // "Changed" = mudança feita pela pessoa (decisão do dono, 2026-12-04, B1): câmera nova ligada ou câmera do perfil
        // desligada não contam (aparecem nos grupos e no −N +M do seletor); uma câmera do perfil tirada do rig (Remove)
        // conta.
        const auto say = [&](const std::string& text) { if (why) *why = text; return std::string("changed"); };
        const auto removed = [&]
        {
            for (const auto& [serial, cam] : profile.state.cameras)
                if (!project.cameras.count(serial)) { if (why) *why = cam.name + " was taken out of the rig (Remove)"; return true; }
            return false;
        };
        if (part == "order")
        {
            if (!profile.hasOrder) return "none";
            if (removed()) return "changed";
            // A ordem só entre as câmeras que estão nos dois
            std::vector<std::string> a, b;
            for (const auto& serial : profile.state.order) if (project.cameras.count(serial)) a.push_back(serial);
            for (const auto& serial : project.order) if (profile.state.cameras.count(serial)) b.push_back(serial);
            if (a == b) return "saved";
            for (size_t i = 0; i < a.size() && i < b.size(); ++i)
                if (a[i] != b[i])
                    return say("order: " + profile.state.cameras.at(a[i]).name + " was " + std::to_string(i + 1) + ", now " + project.cameras.at(a[i]).name + " is there");
            return say("order");
        }
        if (part == "settings")
        {
            if (!profile.hasSettings) return "none";
            if (removed()) return "changed";
            // (câmera nova que o perfil não tem não conta mais: B1, 2026-12-04; substitui a decisão de 2026-11-28)
            for (const auto& [serial, cam] : profile.state.cameras)
            {
                if (cam.settings.empty()) continue;
                const auto it = project.cameras.find(serial);
                if (it == project.cameras.end()) continue;
                for (const auto& [key, v] : cam.settings)
                {
                    const auto now = it->second.settings.find(key);
                    if (now != it->second.settings.end() && now->second.value != v.value)
                        return say("settings: " + cam.name + " " + key + " is " + now->second.label + ", the profile has " + v.label);
                }
            }
            return "saved";
        }
        if (!profile.hasAlignment) return "none";
        // (comparado depois de ler e escrever de novo: espaços e ordem do arquivo não contam)
        const auto norm = [](const std::string& text)
        {
            bool ok = false;
            const JsonLite::Value v = JsonLite::Parse(text, &ok);
            return ok ? JsonLite::Stringify(v, 0) : text;
        };
        return norm(profile.state.alignment) == norm(project.alignment) && profile.state.alignMarks == project.alignMarks ? "saved" : say("alignment");
    }

    std::string InUse(const fs::path& projectRoot)
    {
        std::ifstream in(projectRoot / "stillpoint-rig-profile.txt", std::ios::binary);
        std::string name;
        std::getline(in, name);
        while (!name.empty() && (name.back() == '\r' || name.back() == '\n')) name.pop_back();
        return name;
    }

    void SetInUse(const fs::path& projectRoot, const std::string& name)
    {
        const fs::path file = projectRoot / "stillpoint-rig-profile.txt";
        std::error_code ec;
        if (name.empty()) { fs::remove(file, ec); return; }
        std::ofstream out(file, std::ios::binary | std::ios::trunc);
        out << name << "\n";
    }
}
