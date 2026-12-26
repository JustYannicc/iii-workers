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
  };
  available: boolean;
  readonly onlineOnly: boolean;
  readonly ingredients?: string;
  /** In the shop's own words; missing where it names none. */
  readonly allergens?: string;
  readonly origin?: string;
}

export const products = (): StandInProduct[] => [
  {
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
    allergens: "milk",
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
    allergens: "gluten",
    available: true,
    id: "100000003",
    name: "Spaghetti",
    onlineOnly: false,
    price: 110,
    promotion: { label: "3 for 2", price: 73 },
    size: "500 g",
    unitPrice: "0.22/100g",
  },
  {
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
    allergens: "milk",
    available: true,
    brand: "Alpine",
    id: "100000005",
    name: "Gruyère cheese",
    onlineOnly: false,
    price: 640,
    promotion: { label: "20%", price: 512 },
    size: "250 g",
    unitPrice: "2.56/100g",
  },
  {
    allergens: "gluten",
    available: true,
    id: "100000006",
    name: "Wholemeal bread",
    onlineOnly: false,
    price: 340,
    size: "500 g",
    unitPrice: "0.68/100g",
  },
  {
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
    available: true,
    id: "100000008",
    name: "Sparkling water",
    onlineOnly: true,
    price: 450,
    size: "6 x 1.5 l",
    unitPrice: "0.50/1l",
  },
  {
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
    allergens: "milk",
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
  createdAt: string;
  readonly collaborators: readonly string[];
  readonly items: Map<string, StandInItem>;
  /** Entries the person typed, which are no product. */
  readonly words: readonly string[];
}

export interface StandInAddress {
  readonly uid: string;
  readonly identity: { readonly firstName: string; readonly lastName: string };
  readonly postalAddress: {
    readonly streetName: string;
    readonly streetNumber: string;
    readonly zipCode: string;
    readonly city: string;
  };
  readonly billing: boolean;
  readonly contact: boolean;
  readonly delivery: boolean;
}

export interface StandInOrder {
  readonly id: string;
  /** What the person knows it by. */
  readonly number: number;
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
  readonly addresses: readonly StandInAddress[];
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
    readonly balance: number;
    readonly expiry: string;
  }[];
  readonly receipts: readonly {
    readonly transactionId: string;
    readonly date: string;
    readonly storeName: string;
    readonly amount: number;
    readonly cumulusPoints: number;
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
      billing: true,
      contact: true,
      delivery: false,
      identity: { firstName: "never-read", lastName: "never-read" },
      postalAddress: {
        city: "Sampletown",
        streetName: "Office Lane",
        streetNumber: "2",
        zipCode: "8001",
      },
      uid: "addr2",
    },
    {
      billing: false,
      contact: false,
      delivery: true,
      identity: { firstName: "never-read", lastName: "never-read" },
      postalAddress: {
        city: "Sampletown",
        streetName: "Example Street",
        streetNumber: "1",
        zipCode: "8000",
      },
      uid: "addr1",
    },
  ],
  coupons: [
    {
      discountAmount: 20,
      discountType: "PERCENT_AMOUNT",
      ean: "2000000000011",
      expiryDate: "2099-12-31",
      name: "20% on coffee",
      status: "AVAILABLE",
    },
    {
      discountAmount: 5,
      discountType: "FIXED_AMOUNT",
      ean: "2000000000028",
      expiryDate: "2099-12-31",
      minimumPurchase: 50,
      name: "CHF 5 off from CHF 50",
      status: "ACTIVE",
    },
    ...(
      [
        ["X_TIMES_CUMULUS_POINTS", 10],
        ["FIXED_CUMULUS_POINTS", 500],
        ["FREE_ITEM", 100],
        // A kind the shop's pages do not know.
        ["SURPRISE", 1],
      ] as const
    ).map(([discountType, discountAmount], at) => ({
      discountAmount,
      discountType,
      ean: `200000000010${at}`,
      expiryDate: "2099-12-31",
      minimumPurchase: 0,
      name: "Something in January",
      status: "PREVIEW",
    })),
  ],
  favourites: ["100000001", "100000004", "100000007"],
  lists: [
    {
      collaborators: ["the person"],
      createdAt: "2026-11-02T10:00:00Z",
      id: "cart1",
      items: new Map([["100000001", { quantity: 2 }]]),
      name: "Basket",
      words: [],
    },
    {
      collaborators: ["the person", "someone"],
      createdAt: "2026-03-01T10:00:00Z",
      id: "usual1",
      items: new Map([
        ["100000004", { quantity: 1 }],
        ["100000006", { quantity: 1 }],
        ["100000010", { quantity: 4 }],
      ]),
      name: "The usual",
      words: ["something sweet"],
    },
  ],
  orders: [
    {
      addressId: "addr1",
      createdAt: "2026-11-20T09:00:00",
      id: "ord-past1",
      lines: new Map([
        ["100000002", 2],
        ["100000009", 1],
      ]),
      number: 4_000_000,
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
      cumulusPoints: 23,
      storeName: "Sampletown Main Street",
      transactionId: "rcpt1",
    },
  ],
  vouchers: [{ balance: 10, expiry: "2099-12-31", id: "bon1" }],
});
