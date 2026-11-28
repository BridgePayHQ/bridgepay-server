/** A place in a list, with other spellings used only for matching. */
export interface Place {
  /** Stable code: ISO 3166-2 for states (NG-LA), derived below that. */
  code: string;
  name: string;
  aliases?: string[];
}

export interface LgaPlace extends Place {
  /** City / LCDA choices, where BridgePay has a list (Lagos). */
  cities?: Place[];
}

export interface StatePlace extends Place {
  /** Second level (LGA, district…), where BridgePay has a list (Nigeria). */
  lgas?: LgaPlace[];
}

export interface CountryPlaces {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: string;
  /** What each level is called in this country, for the form. */
  labels: { state: string; lga: string; city: string };
  states: StatePlace[];
}
