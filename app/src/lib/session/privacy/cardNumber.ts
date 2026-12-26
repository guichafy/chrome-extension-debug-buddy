// Faixas de prefixo por tamanho das bandeiras em uso (Visa, Mastercard, Amex,
// Diners, Discover, JCB, UnionPay, Maestro, Elo e Hipercard).
const PREFIX_BY_LENGTH: Record<number, RegExp> = {
	13: /^4/,
	14: /^3[0689]/,
	15: /^3[47]/,
	16: /^(?:4|5|6|35|2[2-7])/,
	17: /^(?:5[06-8]|6)/,
	18: /^(?:5[06-8]|6)/,
	19: /^(?:4|5[06-8]|6)/,
};

function passesLuhn(digits: string): boolean {
	let sum = 0;
	for (let i = 0; i < digits.length; i++) {
		let digit = Number(digits[digits.length - 1 - i]);
		if (i % 2 === 1) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
	}
	return sum % 10 === 0;
}

/**
 * Diferencia um cartão de outros números longos (timestamp em ms, IDs): exige
 * prefixo de bandeira compatível com o tamanho e dígito verificador de Luhn.
 */
export function isCardNumber(value: string): boolean {
	const digits = value.replace(/[ -]/g, '');
	return PREFIX_BY_LENGTH[digits.length]?.test(digits) === true && passesLuhn(digits);
}
