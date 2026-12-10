const progressFormatter = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });

export const formatProgress = (value: number) => progressFormatter.format(value);
