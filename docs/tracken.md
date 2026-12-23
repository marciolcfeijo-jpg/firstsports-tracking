# TM via TRACKen

A integração consulta somente o histórico por número da NF. Não emite etiquetas nem envia pedidos.

1. Confirme o IP público fixo de saída das funções de produção na Vercel. Configure saída estática se necessário. Solicite ao suporte da TRACKen a liberação de todos os IPs de saída com nome e CNPJ da loja, transportadora E.M. Transporte e Logística Ltda e finalidade de consulta de histórico.
2. Salve TRACKEN_USERNAME e TRACKEN_PASSWORD como segredos do servidor em produção e faça novo deploy. O seed (`npm run db:seed`) cria TM desabilitada e preserva configurações existentes.
3. Em Transportadoras, cadastre na TM o CNPJ da filial autorizado para o cabeçalho cpfcnpjtransportadora. Confirme com a TRACKen que o parâmetro notafiscal identifica a remessa sem ambiguidade entre séries e emitentes.
4. Antes de liberar o lote, valide uma NF conhecida em ambiente isolado com saída autorizada. Habilitar a TM também permite consultas agendadas. Compare os horários, a sequência e o status com o portal da transportadora.

A documentação descreve uma lista sem exemplo de JSON. O conector espera status textual, data em DD/MM/AAAA ou AAAA-MM-DD e hora opcional HH:mm ou HH:mm:ss (São Paulo). Confirme com uma amostra sem dados pessoais. O conector descarta os campos de recebedor e documento. HTTP 401 ou 403 pede revisão das credenciais, permissões e IPs. HTTP 404 indica pedido não encontrado.
