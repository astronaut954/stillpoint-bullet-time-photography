#include "rig_profile.h"

#include <chrono>
#include <algorithm>

#include "json_lite.h"

#include <algorithm>
#include <ctime>
#include <set>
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
        if (!profile.hasSettings) state.ratio.clear();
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

    namespace
    {
        long long TrashNow() { return static_cast<long long>(std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count()); }
        fs::path TrashDir(const fs::path& root) { return root / ".trash"; }
        // "<segundos>-<nome>" (com "~2", "~3"... antes do nome se repetir no mesmo segundo: "<segundos>~2-<nome>")
        bool TrashSplit(const std::string& entry, long long& at, std::string& name)
        {
            const size_t dash = entry.find('-');
            if (dash == std::string::npos || dash == 0 || dash + 1 >= entry.size()) return false;
            const std::string head = entry.substr(0, dash);
            const std::string digits = head.substr(0, head.find('~'));
            if (digits.empty() || digits.find_first_not_of("0123456789") != std::string::npos) return false;
            at = std::stoll(digits);
            name = entry.substr(dash + 1);
            return true;
        }
        struct PartInfo { std::string part, profile, at; bool waited = false; };
        PartInfo ReadPartInfo(const fs::path& folder)
        {
            PartInfo info;
            std::ifstream in(folder / "part.json", std::ios::binary);
            std::stringstream text;
            text << in.rdbuf();
            bool ok = false;
            const JsonLite::Value root = JsonLite::Parse(text.str(), &ok);
            if (!ok || !root.isObject()) return info;
            info.part = root.get("part").asString();
            info.profile = root.get("profile").asString();
            info.at = root.get("at").asString();
            info.waited = root.get("waited").asString() == "1";
            if (info.part != "order" && info.part != "settings" && info.part != "alignment") info.part.clear();
            return info;
        }
        bool WritePartInfo(const fs::path& folder, const PartInfo& info)
        {
            JsonLite::Value root = JsonLite::Value::NewObject();
            root.set("part", info.part);
            root.set("profile", info.profile);
            root.set("at", info.at);
            root.set("waited", std::string(info.waited ? "1" : "0"));
            std::ofstream out(folder / "part.json", std::ios::binary | std::ios::trunc);
            out << JsonLite::Stringify(root);
            return static_cast<bool>(out);
        }
        bool TrashEntryOk(const std::string& entry)
        {
            return !entry.empty() && entry.find('/') == std::string::npos && entry.find('\\') == std::string::npos && entry != "." && entry != "..";
        }
    }

    std::string Trash(const fs::path& root, const std::string& name)
    {
        if (!Exists(root, name)) return "";
        std::error_code ec;
        fs::create_directories(TrashDir(root), ec);
        const std::string stamp = std::to_string(TrashNow());
        std::string entry = stamp + "-" + name;
        for (int n = 2; fs::exists(TrashDir(root) / fs::path(entry), ec); ++n) entry = stamp + "~" + std::to_string(n) + "-" + name;
        fs::rename(root / fs::path(name), TrashDir(root) / fs::path(entry), ec);
        return ec ? std::string() : entry;
    }

    std::vector<Trashed> ListTrashed(const fs::path& root)
    {
        std::vector<Trashed> out;
        std::error_code ec;
        for (fs::directory_iterator it(TrashDir(root), ec), end; !ec && it != end; it.increment(ec))
        {
            Trashed t;
            t.entry = it->path().filename().string();
            if (!it->is_directory(ec) || !TrashSplit(t.entry, t.deletedAt, t.name)) continue;
            if (fs::exists(it->path() / "part.json", ec))
            {
                const PartInfo info = ReadPartInfo(it->path());
                if (info.part.empty()) continue;
                t.part = info.part;
                t.name = info.profile;
                t.waited = info.waited;
            }
            else if (!fs::exists(it->path() / "profile.json", ec)) continue;
            t.cameras = static_cast<int>(Rig::Load(it->path() / "rig.json").cameras.size());
            std::error_code e2;
            for (fs::recursive_directory_iterator f(it->path(), e2), fend; !e2 && f != fend; f.increment(e2))
                if (f->is_regular_file(e2)) t.bytes += static_cast<unsigned long long>(f->file_size(e2));
            out.push_back(t);
        }
        std::sort(out.begin(), out.end(), [](const Trashed& a, const Trashed& b) { return a.deletedAt != b.deletedAt ? a.deletedAt > b.deletedAt : a.entry > b.entry; });
        return out;
    }

    bool Retrash(const fs::path& root, const std::string& name, const std::string& entry)
    {
        long long at = 0;
        std::string base;
        std::error_code ec;
        if (!TrashEntryOk(entry) || !TrashSplit(entry, at, base) || !Exists(root, name) || fs::exists(TrashDir(root) / fs::path(entry), ec)) return false;
        fs::create_directories(TrashDir(root), ec);
        fs::rename(root / fs::path(name), TrashDir(root) / fs::path(entry), ec);
        return !ec;
    }

    std::string TrashPart(const fs::path& root, const std::string& profile, const std::string& part, const std::string& at, const std::string& wanted)
    {
        if (!Exists(root, profile)) return "";
        const Profile p = Load(root, profile);
        if (!PartExists(part, p.state)) return "";
        std::error_code ec;
        fs::create_directories(TrashDir(root), ec);
        const std::string stamp = std::to_string(TrashNow());
        std::string entry = stamp + "-" + profile;
        for (int n = 2; fs::exists(TrashDir(root) / fs::path(entry), ec); ++n) entry = stamp + "~" + std::to_string(n) + "-" + profile;
        if (!wanted.empty())
        {
            long long when = 0;
            std::string base;
            if (!TrashEntryOk(wanted) || !TrashSplit(wanted, when, base) || fs::exists(TrashDir(root) / fs::path(wanted), ec)) return "";
            entry = wanted;
        }
        const fs::path folder = TrashDir(root) / fs::path(entry);
        fs::create_directories(folder, ec);
        Rig::State only;
        CopyPart(part, p.state, only);
        PartInfo info;
        info.part = part; info.profile = profile; info.at = at;
        if (ec || !Rig::Save(folder / "rig.json", only) || !WritePartInfo(folder, info)) { fs::remove_all(folder, ec); return ""; }
        return entry;
    }

    bool RestoreTrashedPart(const fs::path& root, const std::string& entry, bool overwrite, bool* conflict, std::string* error)
    {
        std::error_code ec;
        const fs::path folder = TrashDir(root) / fs::path(entry);
        const auto fail = [&](const char* why) { if (error) *error = why; return false; };
        if (!TrashEntryOk(entry) || !fs::exists(folder / "part.json", ec)) return fail("This item is not in the trash anymore.");
        const PartInfo info = ReadPartInfo(folder);
        if (info.part.empty()) return fail("This item cannot be read.");
        if (!Exists(root, info.profile)) return fail("The rig profile of this part does not exist anymore.");
        Profile p = Load(root, info.profile);
        const bool has = info.part == "order" ? p.hasOrder : info.part == "settings" ? p.hasSettings : p.hasAlignment;
        if (has && !overwrite) { if (conflict) *conflict = true; return false; }
        const Rig::State saved = Rig::Load(folder / "rig.json");
        ClearPart(info.part, p.state);
        CopyPart(info.part, saved, p.state);
        if (info.part == "order") { p.hasOrder = true; p.orderAt = info.at; }
        else if (info.part == "settings") { p.hasSettings = true; p.settingsAt = info.at; }
        else { p.hasAlignment = true; p.alignmentAt = info.at; }
        if (!Save(root, p)) return fail("The profile could not be saved.");
        fs::remove_all(folder, ec);
        return true;
    }

    void RenameTrashedParts(const fs::path& root, const std::string& from, const std::string& to)
    {
        std::error_code ec;
        for (fs::directory_iterator it(TrashDir(root), ec), end; !ec && it != end; it.increment(ec))
        {
            if (!fs::exists(it->path() / "part.json", ec)) continue;
            PartInfo info = ReadPartInfo(it->path());
            if (info.part.empty() || info.profile != from) continue;
            info.profile = to;
            WritePartInfo(it->path(), info);
        }
    }

    bool RestoreTrashed(const fs::path& root, const std::string& entry, std::string* name, bool markWaiting)
    {
        long long at = 0;
        std::string base;
        std::error_code ec;
        if (!TrashEntryOk(entry) || !TrashSplit(entry, at, base) || !fs::exists(TrashDir(root) / fs::path(entry) / "profile.json", ec)) return false;
        std::string to = base;
        for (int n = 2; fs::exists(root / fs::path(to), ec); ++n) to = base + " " + std::to_string(n);
        fs::rename(TrashDir(root) / fs::path(entry), root / fs::path(to), ec);
        if (ec) return false;
        if (name) *name = to;
        // As partes retiradas dele antes de ele ser apagado, e que ficaram na lixeira, passam a esperar embaixo da linha
        // "Restored" do perfil
        if (to == base && markWaiting)
            for (fs::directory_iterator it(TrashDir(root), ec), end; !ec && it != end; it.increment(ec))
            {
                long long when = 0;
                std::string n;
                if (!fs::exists(it->path() / "part.json", ec) || !TrashSplit(it->path().filename().string(), when, n) || when > at) continue;
                PartInfo info = ReadPartInfo(it->path());
                if (info.part.empty() || info.profile != base || info.waited) continue;
                info.waited = true;
                WritePartInfo(it->path(), info);
            }
        return true;
    }

    bool DeleteTrashed(const fs::path& root, const std::string& entry)
    {
        std::error_code ec;
        if (!TrashEntryOk(entry) || !fs::exists(TrashDir(root) / fs::path(entry), ec)) return false;
        fs::remove_all(TrashDir(root) / fs::path(entry), ec);
        return !ec;
    }

    void EmptyTrashed(const fs::path& root)
    {
        std::error_code ec;
        fs::remove_all(TrashDir(root), ec);
    }

    void PurgeTrashed(const fs::path& root, int days)
    {
        const long long limit = TrashNow() - static_cast<long long>(days) * 86400;
        for (const Trashed& t : ListTrashed(root))
            if (t.deletedAt < limit) DeleteTrashed(root, t.entry);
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
            if (!from.ratio.empty()) to.ratio = from.ratio;  // (a proporção do rig vai com as Camera settings)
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
        else if (part == "settings") { for (auto& [serial, cam] : state.cameras) cam.settings.clear(); state.ratio.clear(); }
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
            if (!profile.state.ratio.empty() && !project.ratio.empty() && profile.state.ratio != project.ratio)
                return say("settings: the rig ratio is " + project.ratio + ", the profile has " + profile.state.ratio);
            // (câmera tirada do rig conta só em Camera order, que diz quais câmeras fazem parte; decisão do dono, 2026-12-09)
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

    namespace
    {
        // Os números de série das câmeras do alinhamento guardado
        std::map<std::string, JsonLite::Value> AlignEntries(const std::string& text)
        {
            std::map<std::string, JsonLite::Value> out;
            bool ok = false;
            const JsonLite::Value root = JsonLite::Parse(text, &ok);
            if (!ok) return out;
            for (const auto& c : root.get("cameras").items())
                if (!c.get("serial").asString().empty()) out[c.get("serial").asString()] = c;
            return out;
        }
        std::string ShortModel(std::string model)
        {
            for (const char* cut : { "Canon EOS ", "Canon " })
                if (model.rfind(cut, 0) == 0) { model = model.substr(std::string(cut).size()); break; }
            if (model.rfind("Rebel ", 0) == 0) model = model.substr(6);
            return model;
        }
    }

    std::vector<UpdateRow> UpdatePlan(const Profile& profile, const std::vector<Rig::Camera>& connected)
    {
        // A ordem do perfil (as câmeras que ele tem e a ordem não lista vão para o fim)
        std::vector<std::string> P = profile.state.order;
        for (const auto& [serial, cam] : profile.state.cameras)
            if (std::find(P.begin(), P.end(), serial) == P.end()) P.push_back(serial);
        P.erase(std::remove_if(P.begin(), P.end(), [&](const std::string& s) { return !profile.state.cameras.count(s); }), P.end());
        std::vector<std::string> C;
        std::set<std::string> inC;
        for (const auto& cam : connected) { C.push_back(cam.serial); inC.insert(cam.serial); }
        // As câmeras que estão nos dois, em cada ordem; a maior sequência comum fica no mesmo lugar
        std::vector<std::string> a, b;
        for (const auto& s : P) if (inC.count(s)) a.push_back(s);
        for (const auto& s : C) if (profile.state.cameras.count(s)) b.push_back(s);
        std::vector<std::vector<int>> L(a.size() + 1, std::vector<int>(b.size() + 1, 0));
        for (size_t i = a.size(); i-- > 0;)
            for (size_t j = b.size(); j-- > 0;)
                L[i][j] = a[i] == b[j] ? L[i + 1][j + 1] + 1 : std::max(L[i + 1][j], L[i][j + 1]);
        std::set<std::string> stay;
        for (size_t i = 0, j = 0; i < a.size() && j < b.size();)
        {
            if (a[i] == b[j]) { stay.insert(a[i]); ++i; ++j; }
            else if (L[i + 1][j] >= L[i][j + 1]) ++i;
            else ++j;
        }
        // Também mudou de lugar quando as duas vizinhas (entre as câmeras que estão nos dois) mudaram: numa troca de duas
        // câmeras, a maior sequência comum deixa uma delas no lugar, mas as duas trocaram (pedido do dono, 2026-12-05)
        const auto neighbours = [](const std::vector<std::string>& list)
        {
            std::map<std::string, std::pair<std::string, std::string>> out;
            for (size_t i = 0; i < list.size(); ++i)
                out[list[i]] = { i ? list[i - 1] : std::string(), i + 1 < list.size() ? list[i + 1] : std::string() };
            return out;
        };
        const auto before = neighbours(a), after = neighbours(b);
        const auto lostBoth = [&](const std::string& s)
        {
            const auto x = before.find(s), y = after.find(s);
            if (x == before.end() || y == after.end()) return false;
            return x->second.first != y->second.first && x->second.second != y->second.second;
        };
        const auto align = AlignEntries(profile.hasAlignment ? profile.state.alignment : std::string());
        std::map<std::string, UpdateRow> rows;
        std::map<std::string, int> wasAt;
        for (size_t i = 0; i < P.size(); ++i) wasAt[P[i]] = static_cast<int>(i) + 1;
        const auto fill = [&](UpdateRow& r, const std::string& serial)
        {
            r.serial = serial;
            r.was = wasAt.count(serial) ? wasAt[serial] : 0;
            const auto it = profile.state.cameras.find(serial);
            if (it != profile.state.cameras.end())
            {
                r.hasSettings = profile.hasSettings && !it->second.settings.empty();
                r.hasAlign = align.count(serial) > 0;
                r.name = it->second.name; r.model = it->second.model;
            }
        };
        for (size_t i = 0; i < connected.size(); ++i)
        {
            UpdateRow r;
            fill(r, connected[i].serial);
            r.name = connected[i].name; r.model = connected[i].model;  // (o nome de agora)
            r.pos = static_cast<int>(i) + 1;
            r.kind = !r.was ? "newplace" : stay.count(r.serial) && !lostBoth(r.serial) ? "same" : "moved";
            rows[r.serial] = r;
        }
        for (const auto& serial : P)
            if (!inC.count(serial)) { UpdateRow r; fill(r, serial); r.kind = "gone"; rows[serial] = r; }
        // Entre duas câmeras que ficaram no lugar: as novas ocupam, na ordem, o lugar das do perfil que não estão ligadas
        std::vector<std::string> anchors(stay.size());
        {
            size_t k = 0;
            for (const auto& s : C) if (stay.count(s)) anchors[k++] = s;
        }
        for (size_t g = 0; g <= anchors.size(); ++g)
        {
            const std::string from = g ? anchors[g - 1] : std::string(), to = g < anchors.size() ? anchors[g] : std::string();
            const auto between = [&](const std::vector<std::string>& list, auto keep)
            {
                std::vector<std::string> out;
                bool on = from.empty();
                for (const auto& s : list)
                {
                    if (!to.empty() && s == to) break;
                    if (on && keep(s)) out.push_back(s);
                    if (!from.empty() && s == from) on = true;
                }
                return out;
            };
            const auto fresh = between(C, [&](const std::string& s) { return !profile.state.cameras.count(s); });
            const auto gone = between(P, [&](const std::string& s) { return !inC.count(s); });
            for (size_t k = 0; k < fresh.size() && k < gone.size(); ++k)
            {
                UpdateRow& r = rows[fresh[k]];
                r.kind = "replaces";
                r.replaces = rows[gone[k]].name;
                const auto it = profile.state.cameras.find(gone[k]);
                if (profile.hasSettings && it != profile.state.cameras.end() && it->second.model == r.model && !it->second.settings.empty())
                    { r.copyFrom = gone[k]; r.copyFromName = it->second.name; }
            }
        }
        // Câmera nova sem a de mesmo modelo no lugar: as configurações vêm de outra câmera do perfil desse modelo
        for (auto& [serial, r] : rows)
        {
            if ((r.kind != "replaces" && r.kind != "newplace") || !r.copyFrom.empty() || !profile.hasSettings) continue;
            for (const auto& s : P)
            {
                const auto& cam = profile.state.cameras.at(s);
                if (cam.model == r.model && !cam.settings.empty()) { r.copyFrom = s; r.copyFromName = "another " + ShortModel(cam.model); break; }
            }
        }
        std::vector<UpdateRow> out;
        for (const auto& s : C) out.push_back(rows[s]);
        for (const auto& s : P) if (!inC.count(s)) out.push_back(rows[s]);
        return out;
    }

    Profile Updated(const Profile& profile, const Rig::State& work, const std::vector<Rig::Camera>& connected,
                    const std::vector<UpdateRow>& plan, const std::map<std::string, UpdateChoice>& choice)
    {
        Profile p;
        p.name = profile.name;
        const auto pick = [&](const std::string& serial) { const auto it = choice.find(serial); return it == choice.end() ? UpdateChoice() : it->second; };
        std::vector<std::string> now, keptGone;
        for (const auto& cam : connected) if (pick(cam.serial).in) now.push_back(cam.serial);
        for (const auto& s : profile.state.order) if (pick(s).in && std::find(now.begin(), now.end(), s) == now.end()) keptGone.push_back(s);
        std::vector<std::string> saved;  // (a ordem do perfil só com as que ficam: as não ligadas voltam ao lugar delas)
        for (const auto& s : profile.state.order) if (pick(s).in) saved.push_back(s);
        p.state.order = Rig::MergeOrder(saved, now);
        bool anySettings = false;
        for (const auto& r : plan)
        {
            const UpdateChoice c = pick(r.serial);
            if (!c.in) continue;
            Rig::Camera cam;
            const auto prof = profile.state.cameras.find(r.serial);
            const auto live = work.cameras.find(r.serial);
            if (prof != profile.state.cameras.end()) cam = prof->second;
            if (live != work.cameras.end()) { cam.name = live->second.name; cam.model = live->second.model; }
            cam.serial = r.serial;
            if (r.kind == "gone") { if (!c.settings) cam.settings.clear(); }
            else if (c.settings && r.hasSettings) {}  // (as do perfil)
            else if (c.settings && !r.copyFrom.empty()) cam.settings = profile.state.cameras.at(r.copyFrom).settings;
            else cam.settings = live != work.cameras.end() ? live->second.settings : std::map<std::string, Rig::Value>();
            anySettings = anySettings || !cam.settings.empty();
            p.state.cameras[r.serial] = cam;
        }
        int n = 0;
        for (const auto& s : p.state.order) p.state.cameras[s].order = ++n;
        const std::string when = [] { const std::time_t t = std::time(nullptr); char w[32] = ""; std::strftime(w, sizeof(w), "%d %b, %H:%M", std::localtime(&t)); return std::string(w); }();
        p.hasOrder = !p.state.order.empty(); p.orderAt = p.hasOrder ? when : std::string();
        p.hasSettings = anySettings; p.settingsAt = anySettings ? when : std::string();
        // O alinhamento: só as câmeras marcadas, com a posição de agora (a posição entre as ligadas, como o app numera)
        if (profile.hasAlignment)
        {
            bool ok = false;
            JsonLite::Value root = JsonLite::Parse(profile.state.alignment, &ok);
            if (ok)
            {
                std::map<std::string, int> pos;
                int k = 0;
                for (const auto& s : p.state.order) if (std::find(now.begin(), now.end(), s) != now.end()) pos[s] = ++k;
                JsonLite::Value list = JsonLite::Value::NewArray();
                for (const auto& c : root.get("cameras").items())
                {
                    const std::string serial = c.get("serial").asString();
                    const UpdateChoice ch = pick(serial);
                    if (!ch.in || !ch.align) continue;
                    JsonLite::Value one = c;
                    if (pos.count(serial)) { one.set("order", static_cast<double>(pos[serial])); one.set("camera", p.state.cameras[serial].name); }
                    list.push(one);
                }
                if (!list.items().empty())
                {
                    root.set("cameras", list);
                    p.state.alignment = JsonLite::Stringify(root, 0);
                    p.state.alignMarks = profile.state.alignMarks;
                    p.hasAlignment = true; p.alignmentAt = when;
                }
            }
        }
        return p;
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
