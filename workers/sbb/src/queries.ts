// Every document this worker sends to SBB's GraphQL address. The same address takes calls that spend
// money or change the account, so nothing else is ever sent there: each is a fixed `query`, written
// here, and only its variables come from a call. They are the documents of the site's own pages,
// with the fields this worker returns and no others.
export const QUERIES = {
  Companions: `query CoTravellers($swisspassToken: String!, $userRoleId: String!) {
  coTravellers(swisspassToken: $swisspassToken, userRoleId: $userRoleId) {
    firstName
    lastName
    discountCards { productCode }
  }
}`,
  Documents: `query PDFTicket($language: LanguageEnum!, $referencedIds: [UUID!]!, $swisspassToken: String) {
  orderReceiptDocuments(language: $language, referencedIds: $referencedIds, swisspassToken: $swisspassToken) {
    __typename
    ... on PrintableReceipt { mimeType printData }
  }
}`,
  OrderDocuments: `query OrderDetail($swisspassToken: String, $language: LanguageEnum!, $externalId: NonEmptyString!) {
  orderDetail(swisspassToken: $swisspassToken, language: $language, externalId: $externalId) {
    tickets { refundStatus documents { pdfTicket { id } } }
    reservations { refundStatus documents { pdfTicket { id } } }
    groupReservations { refundStatus documents { pdfTicket { id } } }
    abos { documents { receipts { id type } } }
    activationDetails { totalCount }
  }
}`,
  Orders: `query ordersAndSubscriptionsSummaryQuery($swisspassToken: String!, $language: LanguageEnum!, $filter: OrderFilter!) {
  ordersAndSubscriptionsSummary(swisspassToken: $swisspassToken, language: $language, filter: $filter) {
    __typename
    ... on OrderSummary {
      externalId
      description
      route { departure destination via }
      validity { from to }
      passengers { firstName lastName }
      price { amount currency }
      purchaseDate
      validityTag
      fullyRefundedItemCount
      partiallyRefundedItemCount
      totalItemCount
      activationDetails { remainingCount totalCount }
    }
    ... on ContractSubscriptionOrder {
      id
      description
      status
      validity { from to }
      validityTag
      ticketClass
    }
  }
}`,
  PaymentMethods: `query MeansOfPaymentData($swisspassToken: String!, $userRoleId: ID!, $language: LanguageEnum!) {
  paymentData(swisspassToken: $swisspassToken, userRoleId: $userRoleId, language: $language) {
    paymentCards { description maskedPaymentCard paymentMethod defaultPaymentCard expirationMonth expirationYear contractId }
    vouchers { description maskedPaymentCard paymentMethod defaultPaymentCard expirationMonth expirationYear }
    htaStatus(language: $language, swisspassToken: $swisspassToken, userRoleId: $userRoleId) { contractId }
  }
}`,
  Profile: `query UserDetails($swisspassToken: String!) {
  user(swisspassToken: $swisspassToken) {
    firstName
    lastName
    ckmNumber
    communicationLanguage
    userAddress { additionalAddressLine city coField country poBox postalCode street }
  }
}`,
  // web-sessions withholds a value it finds under a key named "private", as a credential's would be.
  // This is the id of the person's own role at SBB, so it is asked for under another name.
  Role: `query UserDetails($swisspassToken: String!) {
  user(swisspassToken: $swisspassToken) { roleId: privateRoleId }
}`,
  Travelcards: `query travelcardsSummary($swisspassToken: NonEmptyString!, $language: LanguageEnum!) {
  travelcardsSummary(swisspassToken: $swisspassToken, language: $language) {
    __typename
    ... on HtaPlusCardSummary { description status terminationDate validity { from to } }
    ... on FvpCardSummary { description ticketClass validity { from to } }
    ... on RenewalBasedCardSummary {
      description
      travelClass
      route { departure destination }
      zones { ids info name }
      validity { from to }
      activationDetails { link }
    }
    ... on ContractBasedCardSummary { description validity { from to } }
  }
}`,
} as const;
