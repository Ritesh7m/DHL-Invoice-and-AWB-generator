export const products = {
  PJ: ["100% Cotton Women's Pajama", "6208210000"],
  Robe: ["100% Cotton Women's Robe", "6208210000"],
  Rompers: ["100% Cotton Women's Romper", "6208210000"],
  Handbag: ["100% Cotton Handbag", "4202224020"],
  "Satin PJ": ["100% Polyester Satin Women's Pajama", "6208220000"],
  "Satin Robes": ["100% Polyester Satin Women's Robe", "6208220000"],
  "Satin Rompers": ["100% Polyester Satin Women's Romper", "6208220000"],
};

export const orderNumberPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/;

export function declaredPricing(quantity) {
  const unitPrice = quantity < 4 ? 5 : 3;
  return {unitPrice, total:quantity * unitPrice};
}

