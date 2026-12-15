export const olistImportBatchSize = 5;

export const olistImportLabels = {
  "ja-importada": "Já importada",
  cadastrada: "Cadastrada",
  ok: "Remessa atualizada",
  conflito: "Conflito no vínculo da NF-e",
  "sem-chave": "Sem chave da NF-e",
  "dados-incompletos": "Dados fiscais ou do destinatário incompletos",
  "sem-remessa": "Sem remessa vinculada",
  cancelado: "Pedido cancelado",
  erro: "Falha ao importar",
} as const;

export type OlistImportStatus = keyof typeof olistImportLabels;

export function isImportedOlistResult(status?: OlistImportStatus) {
  return (
    status === "ok" || status === "cadastrada" || status === "ja-importada"
  );
}
