# Leitura de bancada do DS-K1T673DX

No Mac conectado à rede do terminal, execute a partir de pontalti-core-api, com as dependências do projeto e curl disponíveis.

1. Copie `.env.hikvision.example` para `.env.hikvision`. Informe as credenciais e preencha DEVICE_ENTRADA e DEVICE_SAIDA com os MACs. O coletor descobre o IPv4 por SADP na mesma rede local (multicast UDP 37020), conecta via HTTPS e confere novamente o MAC via ISAPI. Para HTTPS com uma autoridade local, configure o curl para confiar nela via `CURL_CA_BUNDLE`.
2. Confira o relógio do terminal e faça uma marcação de teste. Execute `npm run hikvision:read` para consultar os últimos 15 minutos. Ajuste `HIKVISION_LOOKBACK_MINUTES` para ampliar a janela se necessário.
3. Execute `npm run hikvision:read -- --watch` e faça outra marcação. O leitor imprime uma linha JSON por evento observado, incluindo eventos técnicos. O evento de ponto definido para a Pontalti é 5:75 com matrícula. Ctrl+C encerra o processo.
4. Pare o leitor, faça uma batida e reinicie dentro da janela configurada. Confira se o mesmo identificador e horário aparecem numa segunda consulta. O modo de bancada relê o histórico ao reiniciar. O progresso persistente e o envio ao Pontalti pertencem à etapa seguinte.
5. Execute `npm run test:hikvision` para os testes simulados. HTTP 401 ou 403 indica que é preciso verificar autenticação ou permissões. Em falha de conexão, confira o IP, o esquema HTTP/HTTPS e a confiança no certificado. Em resposta incompatível, registre a versão do firmware e uma amostra anonimizada dos campos retornados.

Para um certificado próprio sem nome válido para o IP, o coletor também aceita `HIKVISION_PUBLIC_KEY_PIN=sha256//...` em HTTPS. Use a impressão SHA-256 da chave pública (SPKI em base64) de um certificado conferido pelo administrador. Uma chave diferente interrompe a conexão.

## Sincronizar com o Pontalti

Aplicar a migração aditiva `prisma/manual-migrations/20261126_terminal_punch.sql` no banco de destino e gerar o cliente com `npx prisma generate` antes de subir a versão da API. Para ensaio, apontar a API a uma base descartável com o schema do projeto. A migração cria o histórico de marcações e o vínculo de matrícula por terminal.

No ambiente da **API**, configurar um segredo exclusivo de pelo menos 32 caracteres em `TIME_CLOCK_TOKEN` e a lista de aparelhos autorizados, por exemplo:

```dotenv
DEVICE_ENTRADA=AA:BB:CC:DD:EE:01
DEVICE_SAIDA=AA:BB:CC:DD:EE:02
```

No **coletor**, usar os mesmos MACs e token e indicar em `TIME_CLOCK_API_URL` a URL completa da rota de ingestão. Para um terminal compartilhado, repetir seu MAC nas duas variáveis. Cada variável aceita múltiplos MACs separados por vírgula. Quando o endereço em uso falha, o coletor repete a descoberta. Se uma VLAN bloquear multicast, colocar o coletor na mesma rede do terminal ou usar a configuração anterior por URL. As configurações antigas continuam disponíveis quando ambas as variáveis de direção estão vazias.

No WSL, se a descoberta pelo Ubuntu falhar, o coletor tenta o SADP pelo PowerShell do Windows. Se a resposta não vier, consulta a tabela de vizinhos IPv4 do Windows pelo MAC. A consulta HTTPS continua no Ubuntu e verifica o certificado ou pin configurado e a identidade do terminal. A descoberta pelo Windows depende da interoperabilidade com powershell.exe.

Quando o Ubuntu alcança o terminal por HTTPS, mas a descoberta SADP falha, configure no `.env.hikvision` uma origem por MAC, por exemplo `HIKVISION_BASE_URL_AABBCCDDEE01=https://192.0.2.1`. Mantenha os MACs de direção, as credenciais e a configuração TLS. O coletor verifica a identidade do equipamento nesse endereço. Se o IP mudar, atualize a URL ou remova a variável para retomar a descoberta automática.

Configure o login de entrada em `USERNAME_ENTRADA` e `PASSWORD_ENTRADA`, e o de saída em `USERNAME_SAIDA` e `PASSWORD_SAIDA`. Para um MAC compartilhado, preencha apenas o par de entrada. Os pares fixos têm prioridade sobre as credenciais antigas. A chave TLS e os códigos de batida podem ser específicos de cada aparelho. Para sobrescrever um valor comum, acrescentar à variável o MAC em maiúsculas sem separadores, por exemplo `HIKVISION_PUBLIC_KEY_PIN_AABBCCDDEE02`.

1. Rodar `npm run hikvision:read -- --watch` com a lista de aparelhos. Usar `HIKVISION_EVENT_TYPES=5:75` nos dois aparelhos. O MAC determina a direção conforme DEVICE_ENTRADA e DEVICE_SAIDA. Eventos sem matrícula e códigos fora da lista são ignorados no envio.
2. Rodar `npm run hikvision:sync` em processo independente. A primeira leitura cobre a janela configurada (padrão de 15 minutos). O checkpoint de cada MAC fica em `.hikvision-state/`, ou no diretório definido por `HIKVISION_STATE_DIR`. Manter esse diretório persistente e exclusivo de uma instância e ambiente. A API confirma cada evento antes do avanço; reenvios são deduplicados por MAC e serial. Inspecionar o stderr para falhas por dispositivo.
3. Por padrão, cada matrícula precisa de vínculo explícito. Para os terminais cadastrados usando o ID decimal exato do funcionário da fábrica, habilitar a associação direta com `TIME_CLOCK_USE_EMPLOYEE_ID=true` na API apenas se todos os terminais seguirem essa convenção. Matrículas diferentes (inclusive com zeros à esquerda) ficam em Ajuste de Horas para o administrador escolher o funcionário e reprocessar as batidas. Manter a associação explícita quando os aparelhos já tiverem numeração independente.
4. Em **Ajuste de Horas**, a seção de inconsistências mostra entradas consecutivas e saídas sem entrada. O administrador pode informar o horário faltante e a justificativa. A API registra a revisão preservando o evento de origem. Um evento atrasado pode resolver a pendência automaticamente quando ainda há um intervalo compatível. Para uma sequência ambígua, conferir e ajustar a jornada pelo processo de horas antes de registrar a conferência.
5. Para executar a suíte de banco, indicar uma base PostgreSQL descartável com nome terminado em `_test` em `TIME_CLOCK_TEST_DATABASE_URL`, aplicar o schema nessa base e executar `npm run test:time-clock`. Executar também `npm run test:hikvision` para o leitor.

## Teste completo no Mac

Com Docker ativo e dependências instaladas na API e no factory-control, execute `npm run hikvision:pilot` na pasta da API. O comando sobe um PostgreSQL exclusivo, cria o funcionário fictício e o login de RH, inicia duas fontes de eventos simuladas e executa o coletor real, a API e o painel. O caso contém duas batidas de entrada, uma de saída e eventos sem matrícula. A configuração e os dados são locais. O cenário fica preservado após reiniciar.

Abra http://127.0.0.1:3310/time-adjustment e use o login salvo em `.hikvision-pilot/simulado/login.txt`. Confira a saída faltante, informe o horário do intervalo e uma justificativa. Em Relatório de Pontos, consulte o funcionário de bancada no intervalo correspondente e confira os dois períodos. Execute `npm run hikvision:status -- --simulado` para consultar o progresso dos dois MACs.

Quando o Hikvision estiver na mesma rede, use `npm run hikvision:pilot -- --physical`. Esse modo lê as credenciais de `.env.hikvision` e abre outro banco de teste, com painel em http://127.0.0.1:3320/time-adjustment e login em `.hikvision-pilot/fisico/login.txt`. Faça uma marcação, vincule a matrícula ao funcionário de bancada no painel e confira o relatório. A API e o token da bancada são configurados automaticamente. Para esse modo, o comando de status usa `--fisico`.

Ctrl+C encerra o coletor, API e painel iniciados pelo comando. O volume de dados persiste. Para parar o PostgreSQL de bancada use `docker stop pontalti-ponto-simulado-db-1` (ou `pontalti-ponto-fisico-db-1` no modo físico).

## Operação na fábrica

Na máquina da rede dos terminais, configure o arquivo de ambiente do coletor, o diretório persistente de checkpoints e o acesso HTTPS à API. Na API, aplique a migração e configure os MACs e o token da fábrica. A bancada local usa seus próprios tokens e bancos.

No servidor Linux da fábrica com systemd e PM2 instalado, execute uma vez, na conta que administra o PM2:

```sh
npm run hikvision:install-boot
```

O instalador verifica a configuração por MAC, habilita a unidade de boot do PM2 via sudo, inicia o coletor e salva a lista atual de processos dessa conta. O computador precisa voltar a ligar quando a energia retornar. Se a API e o banco também estiverem na fábrica, seus serviços precisam voltar a subir para receber as batidas.

Ao iniciar, o coletor procura cada MAC via SADP na rede local. O IP descoberto fica em memória. O coletor tenta novamente se o roteador ou os terminais ainda estiverem inicializando. Ao recuperar a conexão com a API, retoma o histórico confirmado de cada MAC e reenvios são deduplicados. Usar um volume local persistente para os checkpoints. O limite de recuperação é o histórico ainda disponível no terminal.

Para validar a instalação, reinicie a máquina do coletor, ligue os terminais depois e confira `npm run hikvision:status`. O comando deve mostrar uma confirmação recente para cada MAC. Consulte falhas em `pm2 logs pontalti-coletor-ponto`. Se a rede separar equipamentos por VLAN, assegure que o coletor alcance a rede de descoberta multicast dos terminais.
