// The stand-in shop's goods and the one account it knows, all invented. Prices in centimes.

export interface StandInProduct {
  readonly id: string;
  readonly name: string;
  readonly brand?: string;
  readonly size: string;
  readonly unitPrice: string;
  price: number;
  promotion?: {
    readonly price: number;
    readonly label: string;
    readonly until: string;
  };
  available: boolean;
  readonly onlineOnly: boolean;
  readonly ingredients?: string;
  readonly allergens: readonly string[];
  readonly origin?: string;
}

export const products = (): StandInProduct[] => [
  {
    allergens: [],
    available: true,
    id: "100000001",
    name: "Oat drink",
    onlineOnly: false,
    origin: "Switzerland",
    price: 195,
    size: "1 l",
    unitPrice: "1.95/1l",
    ingredients: "Water, oats 10%, sunflower oil, salt",
  },
  {
    allergens: ["milk"],
    available: true,
    brand: "Alpine",
    id: "100000002",
    name: "Whole milk",
    onlineOnly: false,
    origin: "Switzerland",
    price: 175,
    size: "1 l",
    unitPrice: "1.75/1l",
  },
  {
    allergens: ["gluten"],
    available: true,
    id: "100000003",
    name: "Spaghetti",
    onlineOnly: false,
    price: 110,
    promotion: { label: "3 for 2", price: 73, until: "2099-12-31" },
    size: "500 g",
    unitPrice: "0.22/100g",
  },
  {
    allergens: [],
    available: true,
    id: "100000004",
    name: "Bananas",
    onlineOnly: false,
    origin: "Ecuador",
    price: 295,
    size: "1 kg",
    unitPrice: "2.95/1kg",
  },
  {
    allergens: ["milk"],
    available: true,
    brand: "Alpine",
    id: "100000005",
    name: "Gruyère cheese",
    onlineOnly: false,
    price: 640,
    promotion: { label: "20%", price: 512, until: "2099-12-31" },
    size: "250 g",
    unitPrice: "2.56/100g",
  },
  {
    allergens: ["gluten"],
    available: true,
    id: "100000006",
    name: "Wholemeal bread",
    onlineOnly: false,
    price: 340,
    size: "500 g",
    unitPrice: "0.68/100g",
  },
  {
    allergens: [],
    available: true,
    id: "100000007",
    name: "Free-range eggs",
    onlineOnly: false,
    origin: "Switzerland",
    price: 590,
    size: "6 pieces",
    unitPrice: "0.98/1piece",
  },
  {
    allergens: [],
    available: true,
    id: "100000008",
    name: "Sparkling water",
    onlineOnly: true,
    price: 450,
    size: "6 x 1.5 l",
    unitPrice: "0.50/1l",
  },
  {
    allergens: [],
    available: true,
    id: "100000009",
    name: "Tomatoes",
    onlineOnly: false,
    origin: "Spain",
    price: 380,
    size: "500 g",
    unitPrice: "0.76/100g",
  },
  {
    allergens: ["milk"],
    available: true,
    id: "100000010",
    name: "Plain yoghurt",
    onlineOnly: false,
    price: 95,
    size: "180 g",
    unitPrice: "0.53/100g",
  },
];

export interface StandInItem {
  quantity: number;
  note?: string;
  replacement?: { mode: string; productId?: string };
}

export interface StandInList {
  readonly id: string;
  name: string;
  active: boolean;
  readonly collaborators: readonly string[];
  readonly items: Map<string, StandInItem>;
}

export interface StandInOrder {
  readonly id: string;
  readonly createdAt: string;
  status: string;
  slotId: string;
  readonly addressId?: string;
  readonly lines: Map<string, number>;
  /** The price of each product when ordered. */
  readonly prices: Map<string, number>;
}

export interface StandInAccount {
  readonly lists: StandInList[];
  readonly favourites: readonly string[];
  readonly addresses: readonly {
    readonly addressId: string;
    readonly street: string;
    readonly zip: string;
    readonly city: string;
    readonly isDefault: boolean;
  }[];
  readonly orders: StandInOrder[];
  readonly coupons: {
    ean: string;
    name: string;
    status: string;
    discountAmount: number;
    discountType: string;
    minimumPurchase?: number;
    expiryDate: string;
  }[];
  readonly vouchers: readonly {
    readonly id: string;
    readonly amount: number;
    readonly expiryDate: string;
  }[];
  readonly receipts: readonly {
    readonly transactionId: string;
    readonly date: string;
    readonly storeName: string;
    readonly amount: number;
    readonly points: number;
    readonly lines: readonly {
      readonly name: string;
      readonly quantity: number;
      readonly amount: number;
    }[];
  }[];
  payment: string;
  paymentId: string;
}

export const account = (): StandInAccount => ({
  addresses: [
    {
      addressId: "addr1",
      city: "Sampletown",
      isDefault: true,
      street: "Example Street 1",
      zip: "8000",
    },
    {
      addressId: "addr2",
      city: "Sampletown",
      isDefault: false,
      street: "Office Lane 2",
      zip: "8001",
    },
  ],
  coupons: [
    {
      discountAmount: 20,
      discountType: "PERCENT",
      ean: "2000000000011",
      expiryDate: "2099-12-31",
      name: "20% on coffee",
      status: "AVAILABLE",
    },
    {
      discountAmount: 5,
      discountType: "AMOUNT",
      ean: "2000000000028",
      expiryDate: "2099-12-31",
      minimumPurchase: 50,
      name: "CHF 5 off from CHF 50",
      status: "ACTIVE",
    },
  ],
  favourites: ["100000001", "100000004", "100000007"],
  lists: [
    {
      active: true,
      collaborators: [],
      id: "cart1",
      items: new Map([["100000001", { quantity: 2 }]]),
      name: "Basket",
    },
    {
      active: false,
      collaborators: ["someone"],
      id: "usual1",
      items: new Map([
        ["100000004", { quantity: 1 }],
        ["100000006", { quantity: 1 }],
        ["100000010", { quantity: 4 }],
      ]),
      name: "The usual",
    },
  ],
  orders: [
    {
      addressId: "addr1",
      createdAt: "2026-11-20T09:00:00Z",
      id: "ord-past1",
      lines: new Map([
        ["100000002", 2],
        ["100000009", 1],
      ]),
      prices: new Map([
        ["100000002", 175],
        ["100000009", 380],
      ]),
      slotId: "past-slot",
      status: "DELIVERED",
    },
  ],
  payment: "TWINT",
  paymentId: "pm-1",
  receipts: [
    {
      amount: 23.4,
      date: "2026-12-01",
      lines: [
        { amount: 3.9, name: "Oat drink", quantity: 2 },
        { amount: 19.5, name: "Coffee beans", quantity: 1 },
      ],
      points: 23,
      storeName: "Sampletown Main Street",
      transactionId: "rcpt1",
    },
  ],
  vouchers: [{ amount: 10, expiryDate: "2099-12-31", id: "bon1" }],
});
