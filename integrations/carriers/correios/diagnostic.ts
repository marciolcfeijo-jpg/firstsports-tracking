import { z } from "zod";

export const trackingRequest =
  "GET /srorastro/v1/objetos/{codigoObjeto}?resultado=T";

// Only fixed vocabulary can leave the adapter, including in logs and clipboard data.
const vocabulary = [
  "objeto",
  "objetos",
  "código",
  "códigos",
  "rastreio",
  "rastreamento",
  "postagem",
  "postado",
  "postados",
  "etiqueta",
  "brasil",
  "internacional",
  "remetente",
  "destinatário",
  "contrato",
  "cartão",
  "cliente",
  "usuário",
  "cpf",
  "cnpj",
  "token",
  "serviço",
  "api",
  "sro",
  "acesso",
  "consulta",
  "autorização",
  "permissão",
  "vínculo",
  "vinculado",
  "vinculados",
  "pertence",
  "pertencem",
  "possui",
  "autorizado",
  "autorizada",
  "permitido",
  "permitida",
  "negado",
  "negada",
  "habilitado",
  "habilitada",
  "bloqueado",
  "expirado",
  "informado",
  "informados",
  "informada",
  "encontrado",
  "encontrados",
  "localizado",
  "registrado",
  "disponível",
  "indisponível",
  "inexistente",
  "inválido",
  "inválida",
  "inválidos",
  "válido",
  "válida",
  "obrigatório",
  "parâmetro",
  "parâmetros",
  "resultado",
  "formato",
  "requisição",
  "dados",
  "quantidade",
  "limite",
  "excedido",
  "prazo",
  "período",
  "data",
  "dias",
  "evento",
  "eventos",
  "sistema",
  "erro",
  "falha",
  "interno",
  "processamento",
  "não",
  "sem",
  "foi",
  "foram",
  "é",
  "está",
  "estão",
  "para",
  "por",
  "pelo",
  "ao",
  "aos",
  "do",
  "da",
  "de",
  "no",
  "na",
  "ou",
  "e",
  "…",
] as const;
const normalize = (value: string) =>
  value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const words = new Map(vocabulary.map((word) => [normalize(word), word]));
export const safeMessageSchema = z
  .string()
  .max(500)
  .refine((value) =>
    value
      .split(" ")
      .every((word) => vocabulary.some((allowed) => allowed === word)),
  );

export function safeMessage(message: string) {
  const parts: string[] = [];
  const filtered = normalize(message)
    .split(/\s+/)
    .map((part) => (part.includes("@") || part.includes("://") ? "0" : part))
    .join(" ");
  for (const token of filtered.match(/[a-z0-9_]+/g) ?? []) {
    const word = words.get(token) ?? "…";
    if (word !== "…" || parts.at(-1) !== "…") parts.push(word);
    if (parts.length === 32) {
      parts.push("…");
      break;
    }
  }
  const excerpt = parts.join(" ");
  return excerpt && excerpt !== "…" ? excerpt : undefined;
}
