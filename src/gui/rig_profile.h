#pragma once

// Rig profiles (ideia e decisões do dono, 2026-11-28): uma configuração com nome, guardada fora dos Projects, para
// usar o mesmo rig em vários deles. Tem até três partes, cada uma guardada, sobrescrita ou retirada em separado:
//   - order: a ordem das câmeras;
//   - settings: as configurações de cada câmera;
//   - alignment: o alinhamento das câmeras (com a proporção e a resolução das sessões novas, que vivem nele).
// O perfil é uma CÓPIA: o que muda no Project depois não muda o perfil; o app mostra a parte como "changed" e a pessoa
// sobrescreve ou salva um perfil novo. Carregar um perfil carrega todas as partes que ele tem.
// Cada perfil é uma pasta em <dados do app>/rig-profiles/<nome>/: rig.json (o mesmo formato do rig do Project) e
// profile.json (quais partes tem e quando cada uma foi guardada).

#include "rig_state.h"

#include <filesystem>
#include <map>
#include <string>
#include <vector>

namespace RigProfile
{
    struct Profile
    {
        std::string name;
        bool hasOrder = false, hasSettings = false, hasAlignment = false;
        std::string orderAt, settingsAt, alignmentAt;  // "27 Nov, 15:52"
        Rig::State state;
    };
    std::filesystem::path Root(const std::filesystem::path& appData);
    std::vector<std::string> Names(const std::filesystem::path& root);  // em ordem alfabética
    bool Exists(const std::filesystem::path& root, const std::string& name);
    Profile Load(const std::filesystem::path& root, const std::string& name);
    bool Save(const std::filesystem::path& root, const Profile& profile);
    bool Remove(const std::filesystem::path& root, const std::string& name);
    bool Rename(const std::filesystem::path& root, const std::string& from, const std::string& to);

    // Lixeira dos perfis (pedido do dono, 2026-12-20): apagar um perfil leva a pasta dele para
    // <dados do app>/rig-profiles/.trash/<segundos>-<nome>/, de onde volta pela janela Trash (como projetos,
    // sessões, fotos e edições). entry = o nome dessa pasta.
    struct Trashed
    {
        std::string entry, name;  // name: o perfil (num item de parte, o perfil de onde ela saiu)
        std::string part;         // "" = o perfil inteiro; "order", "settings" ou "alignment" = só essa parte (Remove)
        long long deletedAt = 0;
        // (parte) o perfil dela foi apagado depois dela e já voltou da lixeira sem ela: na janela Trash ela fica embaixo
        // de uma linha "Restored" do perfil, como as fotos de uma sessão restaurada (pedido do dono, 2026-12-20)
        bool waited = false;
        int cameras = 0;
        unsigned long long bytes = 0;
    };
    std::string Trash(const std::filesystem::path& root, const std::string& name);  // devolve entry ("" se falhou)
    std::vector<Trashed> ListTrashed(const std::filesystem::path& root);
    // Volta com o nome que tinha; se já existe outro com esse nome, "<nome> 2", "<nome> 3"... (o nome final em name)
    bool RestoreTrashed(const std::filesystem::path& root, const std::string& entry, std::string* name, bool markWaiting = true);
    bool DeleteTrashed(const std::filesystem::path& root, const std::string& entry);
    void EmptyTrashed(const std::filesystem::path& root);
    void PurgeTrashed(const std::filesystem::path& root, int days);
    // O desfazer de um Restore: o perfil volta para a lixeira na mesma pasta (mesmo nome e mesma data de antes)
    bool Retrash(const std::filesystem::path& root, const std::string& name, const std::string& entry);
    // Uma parte retirada do perfil (Remove) vai para a lixeira; at = quando ela tinha sido guardada no perfil
    // (entry: a pasta a usar, no desfazer de um Restore; vazia = uma pasta nova, com a hora de agora)
    std::string TrashPart(const std::filesystem::path& root, const std::string& profile, const std::string& part, const std::string& at, const std::string& entry = std::string());
    // A parte volta para o perfil dela (que precisa existir). Se o perfil já tem essa parte de novo: sem overwrite,
    // não volta e conflict fica true (o app pergunta); com overwrite, entra no lugar da de agora, como um Overwrite
    // (decisão do dono, 2026-12-20)
    bool RestoreTrashedPart(const std::filesystem::path& root, const std::string& entry, bool overwrite, bool* conflict, std::string* error);
    void RenameTrashedParts(const std::filesystem::path& root, const std::string& from, const std::string& to);
    // Nome que pode virar pasta: sem barras, sem ponto no começo, até 80 letras
    bool ValidName(const std::string& name);

    // Copia uma parte ("order", "settings", "alignment") do Project para o perfil (ou do perfil para o Project)
    void CopyPart(const std::string& part, const Rig::State& from, Rig::State& to);
    void ClearPart(const std::string& part, Rig::State& state);
    // A parte existe no estado do Project? (sem câmeras não há ordem nem configurações; sem alinhamento, não há o que guardar)
    bool PartExists(const std::string& part, const Rig::State& state);
    // "saved" (igual ao que o Project tem), "changed" ou "none" (o perfil não tem a parte)
    // why: se "changed", a primeira diferença em palavras (vai para Show technical details)
    std::string PartStatus(const std::string& part, const Profile& profile, const Rig::State& project, std::string* why = nullptr);

    // Update profile (protótipos N3 e S3a, escolhidos pelo dono em 2026-12-04): o perfil passa a ser o das câmeras ligadas.
    // Cada câmera, comparando a ordem do perfil com a de agora (a de agora vem do Reorder by photo, ou é a que está, com
    // Skip). As câmeras que estão nos dois e mantêm a ordem entre si ficam no mesmo lugar ("same"); as outras dos dois
    // mudaram de lugar ("moved"). Entre duas câmeras que ficaram, uma nova ocupa o lugar de uma do perfil que não está
    // ligada ("replaces"), uma por uma, na ordem; a nova que sobra está num lugar novo ("newplace"); a do perfil que não
    // está ligada é "gone".
    struct UpdateRow
    {
        std::string serial, name, model, kind;  // kind: same, moved, replaces, newplace, gone
        int pos = 0, was = 0;                   // posição agora (só as ligadas) e no perfil (0 = não estava)
        std::string replaces;                   // replaces: o nome da câmera do perfil cujo lugar ela ocupa
        std::string copyFrom, copyFromName;     // câmera nova: de qual câmera do perfil vêm as configurações (mesmo modelo)
        bool hasSettings = false, hasAlign = false;  // o perfil tem configurações / alinhamento desta câmera
    };
    // connected: as câmeras ligadas, na ordem de agora (série, nome e modelo)
    std::vector<UpdateRow> UpdatePlan(const Profile& profile, const std::vector<Rig::Camera>& connected);
    // O que a pessoa marcou para cada câmera: fica no perfil (in), configurações do perfil ou copiadas (settings),
    // alinhamento do perfil (align). Sem marcar settings, a câmera ligada leva as configurações que tem agora (work).
    struct UpdateChoice { bool in = false, settings = false, align = false; };
    Profile Updated(const Profile& profile, const Rig::State& work, const std::vector<Rig::Camera>& connected,
                    const std::vector<UpdateRow>& plan, const std::map<std::string, UpdateChoice>& choice);

    // O perfil em uso num Project: <Project>/stillpoint-rig-profile.txt
    std::string InUse(const std::filesystem::path& projectRoot);
    void SetInUse(const std::filesystem::path& projectRoot, const std::string& name);
}
