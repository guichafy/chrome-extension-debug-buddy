# Integração contínua e proteção da main

Abra PRs curtos para `main`. Cada atualização valida o merge de teste e cancela a execução anterior do mesmo PR. Um push sem PR em uma branch de trabalho não dispara a suíte. Para uma validação avulsa, use **Actions → CI → Run workflow**.

| Evento | Verificações |
| --- | --- |
| PR para `main` | `npm run verify`, ZIP local sem upload, E2E completo e Semgrep |
| PR alterando `app/`, `.github/` ou `docs/performance.md` | Também executa os cenários curtos de performance sem retries |
| CI manual | Todos os gates, incluindo performance curta |
| Push na `main` | O semantic-release avalia os commits. Só uma versão nova gera build, validação MV3, testes `@release` com imagens e GitHub Release com o ZIP |
| Segunda-feira | Performance com soak às 06:30 UTC e Semgrep às 08:17 UTC |

O check **quality-gate** exige sucesso de build e testes, E2E, Semgrep e cálculo de escopo. Só aceita performance pulada quando o diff comprova que ela não se aplica. Uma falha no diff bloqueia o gate. O cálculo compara o merge de teste com a base do PR, inclusive em branches de forks. Os jobs compilam em paralelo em runners isolados. A release gera o próprio build com a versão final.

## Proteção da main

O [ruleset ativo](https://github.com/guichafy/chrome-extension-debug-buddy/rules/6043010) exige PR, conversas resolvidas, branch atualizada e o check `quality-gate` do GitHub Actions. Bloqueia exclusões e force pushes. A lista de bypass está vazia, inclusive para administradores e automações. A regra permite que o mantenedor integre o próprio PR após os gates, com zero aprovações externas obrigatórias.

A [configuração versionada](../.github/rulesets/main.json) registra a política. Mudanças nesse arquivo precisam ser aplicadas também no GitHub. Confira as regras efetivas com `gh api repos/guichafy/chrome-extension-debug-buddy/rules/branches/main` e a lista de exceções com `gh api repos/guichafy/chrome-extension-debug-buddy/rulesets/6043010 --jq .bypass_actors`. Consulte a [documentação de rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository).

O semantic-release marca o commit integrado com uma tag. As alterações de versão no pacote, lockfile e manifesto ficam no runner. O envio à loja é manual e usa o ZIP anexado à GitHub Release. Para conferir uma versão publicada, consulte a tag e o manifesto do ZIP. O manifesto no código-fonte mantém a versão de desenvolvimento.

## Semgrep

As [regras locais](../.semgrep/project.yml) barram testes focados com `.only` e imports diretos de i18n em pontos de entrada fora da UI. O validador do bundle continua responsável por dependências transitivas. As regras locais e seus testes rodam inclusive em forks e no Dependabot. O secret opcional `SEMGREP_APP_TOKEN` habilita também as políticas da organização. Quando indisponível, o log registra explicitamente o escopo local.

Para reproduzir o job com Semgrep 1.190.0 a partir de `app/`, use um subshell na raiz para manter os caminhos das regras relativos ao Git.

```bash
(
  cd .. &&
  semgrep --test --metrics=off --config .semgrep/project.yml tests/semgrep/project.ts &&
  semgrep scan --metrics=off --config .semgrep/project.yml --error --strict app/src app/e2e
)
```

Mantenha os testes que produzem imagens da release marcados com `@release`. Veja [publicação](../app/RELEASING.md) e [orçamentos de performance](performance.md).
