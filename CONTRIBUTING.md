# Como contribuir com o BinText

Obrigado por ajudar a melhorar o BinText!

## Adicionando suporte a um novo formato de jogo

1. **Formatos baseados em texto**:
   - Adicione o identificador em `GameFileFormat` e `FORMAT_LABELS` dentro de `src/lib/universalEngine.ts`.
   - Implemente a detecção em `detectTextFormat`.
   - Crie o parser (`parseXxxFile`) retornando `UniversalParseResult` e conecte-o em `parseStructuredGameFile`.
   - Implemente a reconstrução lossless em `rebuildStructuredFile`.
2. **Novos formatos / containers binários**:
   - Adicione a assinatura mágica em `detectFileSignature` dentro de `src/lib/binEngine.ts`.
   - Garanta que `buildPatchedBinary` preserve o tamanho exato, o cabeçalho e não crie sobreposições de bytes.

## Boas práticas antes de enviar um PR

- Rode `npm run lint` e `npm run build` sem erros.
- Teste a **ida e volta** (extrair -> traduzir -> aplicar -> reler) para garantir que acentos, tokens (`%s`, `{0}`, `\n`) e o cabeçalho original continuam intactos.
- Nunca faça commit de arquivos `.env` ou chaves de API.
