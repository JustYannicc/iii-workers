// What the worker serves: the home layer's provider operations under home-assistant::home::…,
// marked internal. Their shapes are the layer's (smart-home/provider); agents call smart-home::… instead.
import { providerContracts } from "smart-home/provider";

/** The backend's name at the layer, which is the worker's: one Home Assistant per engine. */
export const BACKEND = "home-assistant";

export const {
  act,
  actions,
  areas,
  browse,
  devices,
  history,
  image,
  info,
  reach,
  search,
  states,
} = providerContracts(BACKEND);
