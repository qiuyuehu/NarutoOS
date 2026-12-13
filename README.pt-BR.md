<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · Português (Brasil)</p>

<h1 align="center">Naruto OS</h1>

<p align="center">Um launcher de Naruto Online para Mac</p>

<p align="center">Jogue nos servidores do Brasil ou da China. O Naruto OS é gratuito e já inclui o Flash.</p>

<p align="center"><a href="https://github.com/qiuyuehu/NarutoOS/releases/latest"><strong>Baixar para macOS</strong></a>　·　<a href="#download-e-instalação">Como instalar</a>　·　<a href="https://github.com/qiuyuehu/NarutoOS/releases">Histórico de versões</a></p>

![Servidor do Brasil no modo claro](NarutoOS/docs/images/launcher.pt-BR.jpg)

## Abra várias contas de uma vez

Selecione três perfis e o botão muda para **Jogar × 3**. Com um clique, cada conta abre em uma aba da mesma janela.

![Três perfis do Brasil selecionados no modo escuro](NarutoOS/docs/images/accounts.pt-BR.jpg)

Use `⌃Tab` para alternar entre contas. As outras abas continuam rodando, mas só a aba ativa reproduz áudio. Cada perfil mantém o login até você sair ou a sessão expirar.

## Ajustes do jogo

Pressione `⌘,` para abrir os ajustes. O launcher lembra a qualidade gráfica escolhida. No servidor brasileiro, você também pode ativar a tradução de algumas telas para o chinês.

<details>
<summary>Ver ajustes e assistentes de eventos</summary>

![Qualidade gráfica, acesso ao servidor chinês e versão do Flash](NarutoOS/docs/images/settings.pt-BR.jpg)

- **Versões do Flash**: escolha o Flash 31 ou 34. Reinicie o jogo para aplicar a alteração.
- **Assistente do Damo**: disponível quando o Damo aparece na rotação de fim de semana do servidor chinês ou no evento de Ano-Novo do servidor brasileiro. Inicie a rodada e clique em **完成本轮** (Concluir rodada) para terminar os golpes restantes. A próxima rodada começa só quando você quiser.
- **Assistente de Treinamento de Ninjutsu**: compatível com duas variantes da atividade. Cada clique conclui uma sequência de selos manuais; execute separadamente as três sequências diárias.

</details>

## Download e instalação

Baixe o ZIP para o seu Mac em [GitHub Releases](https://github.com/qiuyuehu/NarutoOS/releases/latest). Consulte **Sobre Este Mac** para identificar o chip.

- **Apple Silicon (série M), macOS 15 ou posterior** — escolha `-macOS-AppleSilicon.zip`. Instale o Rosetta se o sistema solicitar ao abrir o jogo.
- **Intel, macOS 12 ou posterior** — escolha `-macOS-Intel-Test.zip`. Esta é a versão de teste para Intel com suporte previsto para o Monterey.

Descompacte o ZIP e arraste **Naruto OS.app** para a pasta Aplicativos. O Flash já está incluído. A partir da versão 0.3.14, o app seleciona a atualização para a arquitetura instalada. Quem usa a versão de teste 0.3.13 para Intel precisa instalar a nova versão manualmente uma vez.

O app é assinado localmente, mas ainda não passou pela notarização da Apple. Se o macOS bloquear a primeira abertura, confirme que o app veio deste repositório e siga as [instruções da Apple](https://support.apple.com/pt-br/102445) para abri-lo.

[Executar a partir do código-fonte](NarutoOS/README.md#运行) · [Relatar um problema](https://github.com/qiuyuehu/NarutoOS/issues)

## Licença e aviso

O código original do launcher está disponível sob a [Licença MIT](LICENSE). Os recursos do jogo, o conteúdo de tradução, os arquivos do assistente do Damo e os componentes de terceiros usados em tempo de execução não estão incluídos nessa licença. Consulte os [Avisos de terceiros](THIRD_PARTY_NOTICES.md) para obter mais detalhes.

Este projeto é fornecido para fins de aprendizado, troca de conhecimento e pesquisa técnica. Não tenho autorização da empresa responsável pelo jogo nem dos titulares dos direitos dos componentes relacionados, e o projeto não é afiliado a eles. Antes de usar, consulte os termos de uso e as regras do seu servidor, especialmente as regras sobre recursos auxiliares. Não posso garantir que a empresa responsável pelo jogo permita esses recursos nem que uma conta esteja livre de medidas antitrapaça, restrições de login ou suspensão. O site oficial, os recursos do jogo, as condições de rede e as atualizações do macOS podem afetar o funcionamento, e as sessões de login podem expirar. O projeto é fornecido no estado atual, sem promessa de atualizações contínuas ou compatibilidade com todos os dispositivos. Na medida permitida por lei, o autor e os colaboradores não se responsabilizam por perdas de conta, progresso, dados ou outros prejuízos decorrentes do uso deste projeto; isso não exclui responsabilidades que não possam ser legalmente afastadas.

---

Mantido por Youye. GPT / Codex contribuíram com a implementação do código, a depuração e a organização da documentação.
