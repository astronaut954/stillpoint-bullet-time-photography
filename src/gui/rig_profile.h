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

    // O perfil em uso num Project: <Project>/stillpoint-rig-profile.txt
    std::string InUse(const std::filesystem::path& projectRoot);
    void SetInUse(const std::filesystem::path& projectRoot, const std::string& name);
}
