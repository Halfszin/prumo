# Política de Privacidade do Prumo

Versão 1.2 · em vigor desde 1º de dezembro de 2026

O Prumo é um organizador de arquivos para Windows, de código aberto (licença MIT). Esta política explica, em linguagem simples, o que acontece com seus dados.

## Resumo

- **O Prumo não coleta nenhum dado seu.** Não há conta, cadastro, propaganda, estatísticas de uso, telemetria nem rastreamento.
- **O Prumo não usa cookies.**
- **Tudo o que você cria fica só no seu computador.** Nada é enviado ao autor do Prumo nem a terceiros.

## O que fica guardado no seu computador

Para funcionar, o Prumo guarda na pasta `%APPDATA%\Prumo` do seu usuário do Windows:

- suas configurações, regras de organização, quadro, lembretes, favoritos e etiquetas (arquivo `prumo.json`);
- suas notas e as imagens que você coloca nelas (pasta `notas`);
- o histórico das organizações, com os caminhos dos arquivos movidos, para você poder desfazer;
- um registro técnico das atualizações (`update.log`), para entender falhas de atualização;
- o índice da busca (`indice-busca.json`): o texto lido dos seus PDFs, Word, Excel e textos, para a busca no conteúdo ser rápida.

O Prumo lê os arquivos das pastas que você abre para mostrar, organizar, procurar dentro deles e achar duplicados. Essa leitura acontece no seu computador e o conteúdo dos arquivos não sai dele.

## Conexões com a internet

- **Atualizações:** o Prumo procura uma versão nova no GitHub (github.com) a cada poucas horas e, se houver, baixa o instalador. Como em qualquer download, o GitHub recebe o endereço IP do seu computador e dados técnicos da conexão, de acordo com a [declaração de privacidade do GitHub](https://docs.github.com/pt/site-policy/privacy-policies/github-general-privacy-statement). Você pode desligar isso em Configurações > Privacidade e dados; desligado, o Prumo não se conecta a nada.
- **Links nas notas:** quando você clica num link de uma nota, ele abre no seu navegador, fora do Prumo.
- **Corretor ortográfico:** usa o corretor do próprio Windows, no seu computador.
- **Acesso pelo celular** (desligado até você ligar, em Configurações > Celular): o Prumo passa a aceitar conexões só da sua rede local (o Wi-Fi de casa), e só de aparelhos com o código de pareamento do QR code. Os arquivos, notas, lembretes e cartões vão direto do computador para o celular, pela sua rede, sem passar pela internet nem por servidor nenhum. O celular guarda só o código de pareamento e as suas preferências de aparência. Gerar um novo código desconecta os celulares; desligar a opção fecha o acesso.

Nenhuma outra conexão é feita.

## Por quanto tempo os dados ficam guardados

| Dado | Limite |
| --- | --- |
| Histórico de organizações | 90 dias ou as últimas 200 ações, o que vier primeiro |
| Registro de atualizações | até cerca de 512 KB; o mais antigo é apagado |
| Imagens que nenhuma nota usa mais | apagadas depois de 1 dia |
| Marcas de lembretes já avisados | 3 dias |
| Índice da busca dentro dos arquivos (o texto lido de PDF, Word, Excel e textos) | no seu computador; cada item é apagado depois de 30 dias sem uso |
| Notas, regras, quadro, lembretes e configurações | até você apagar |

## Seus direitos

A Lei Geral de Proteção de Dados (LGPD, Lei 13.709/2018) garante a você, entre outros, o acesso, a portabilidade e a eliminação dos seus dados. Como tudo fica no seu computador, você exerce esses direitos diretamente, em Configurações > Privacidade e dados:

- **Ver seus dados:** abre a pasta onde o Prumo guarda tudo.
- **Exportar seus dados:** salva uma cópia de tudo numa pasta que você escolher.
- **Apagar todos os seus dados:** apaga tudo o que o Prumo guardou e o reinicia do zero. Os arquivos que você organizou não são tocados.

Desinstalar o Prumo e apagar a pasta `%APPDATA%\Prumo` também remove tudo.

## Crianças

O Prumo não coleta dados de ninguém, inclusive de crianças e adolescentes.

## Mudanças nesta política

Se esta política mudar, o Prumo mostra um aviso na próxima vez que for aberto, e a versão nova fica disponível no aplicativo e no repositório do projeto.

## Contato

Dúvidas sobre privacidade: abra um chamado em [github.com/Halfszin/prumo/issues](https://github.com/Halfszin/prumo/issues).
