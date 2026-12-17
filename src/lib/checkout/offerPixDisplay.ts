/**
 * Ofertas por tamanho: valor do Pix que a tela do checkout pode mostrar.
 * - Pedido sem item de oferta (sem cotação do servidor): undefined → a tela usa a conta de sempre.
 * - Total da tela igual ao do servidor: mostra o valor exato do Pix calculado no servidor.
 * - Total diferente (prêmio ou frete alterado agora): não promete desconto; a cobrança real nunca fica acima do exibido.
 */
export function offerPixDisplayAmount(
  quote: { total: number; pix_total: number } | null | undefined,
  payableAmount: number,
): number | undefined {
  if (!quote) return undefined;
  return Math.abs(Number(quote.total) - payableAmount) < 0.01 ? Number(quote.pix_total) : payableAmount;
}
