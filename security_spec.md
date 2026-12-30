# Security Specification — Catálogo de Jogos Traduzidos

## 1. Data Invariants
1. **Default Deny**: Qualquer caminho fora de `/catalogGames/{gameId}` e `/catalogGames/{gameId}/chunks/{chunkId}` é bloqueado.
2. **Sem PII**: Nenhum email, telefone, endereço ou dado pessoal é salvo no catálogo público; apenas `authorName` (apelido público) e `ownerId` (UID).
3. **Identidade verificada na escrita**: Somente usuários autenticados com `email_verified == true` podem criar, atualizar ou apagar documentos.
4. **Integridade de propriedade**: `ownerId` deve ser exatamente `request.auth.uid` na criação e é imutável na atualização.
5. **Visibilidade estrita na leitura/listagem**: Jogos `private` só podem ser lidos ou listados pelo próprio `ownerId`. Jogos `public` podem ser pesquisados por qualquer usuário.
6. **Master Gate em subcoleções**: Chunks em `/catalogGames/{gameId}/chunks/{chunkId}` consultam o documento pai com `get()` para garantir que leitura só acontece se o pai for `public` ou do mesmo `ownerId`, e escrita/deleção somente pelo `ownerId` do pai.
7. **Campos imutáveis e timestamps do servidor**: `createdAt`, `ownerId` são imutáveis; `createdAt == request.time` na criação e `updatedAt == request.time` na atualização.
8. **Limites de tamanho e tipos**: Todo campo string tem limite `.size()`, `entries` é limitado a `1..400` itens com `entries[0] is map`, `gameId`/`chunkId` validados por `isValidId()`.
9. **Sem campos sombra**: `hasAll` + `hasOnly` na criação e `affectedKeys().hasOnly(...)` em cada ação de atualização.

## 2. Dirty Dozen Payloads (todos devem retornar PERMISSION_DENIED)
1. Criar `catalogGames/g1` sem autenticação.
2. Criar `catalogGames/g1` com `email_verified: false`.
3. Criar `catalogGames/g1` com `ownerId` de outro usuário (Identity Spoofing).
4. Criar `catalogGames/g1` com campo extra `isAdmin: true` (Shadow Field).
5. Criar `catalogGames/bad$id` com caracteres inválidos no ID (ID Poisoning).
6. Criar `catalogGames/g1` com `gameTitle` de 500 caracteres (Boundary Poisoning).
7. Criar `catalogGames/g1` com `externalUrl: "javascript:alert(1)"` (URL Poisoning).
8. Criar `catalogGames/g1` com `createdAt` falso do cliente (`!= request.time`).
9. Atualizar `catalogGames/g1` de outro usuário alterando `gameTitle` ou `description`.
10. Atualizar `catalogGames/g1` público incrementando `downloads` em `+50` (só `+1` é permitido).
11. Ler/listar `catalogGames` onde `visibility == 'private'` por usuário que não é o dono.
12. Criar `catalogGames/g1/chunks/c0` com `entries.size() > 400` ou em um jogo de outro usuário.
