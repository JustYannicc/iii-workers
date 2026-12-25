// The lists this layer keeps itself, for items of any service, served as a backend named
// `watching`, so they show beside every service's lists and are read the same way.
import { providerContracts } from "./provider-contracts.ts";

const own = providerContracts("watching");

export const ownVersion = own.version;
export const ownLists = own.lists;
export const ownListItems = own.listItems;
export const addToOwnList = own.addToList;
export const removeFromOwnList = {
  ...own.removeFromList,
  keeps:
    "The list still holds the item, marked as taken off, and list-items::add puts it back where it was.",
};
