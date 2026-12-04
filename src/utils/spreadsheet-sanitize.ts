/**
 * Neutraliza strings que iniciam com prefixos interpretados como fórmulas
 * em softwares de planilha (Excel / LibreOffice Calc), preservando números e datas.
 */
export function neutralizarFormulaPlanilha(valor: unknown): unknown {
  if (typeof valor !== 'string') {
    return valor;
  }

  if (/^[=+\-@\t\r]/.test(valor)) {
    return `'${valor}`;
  }

  return valor;
}
