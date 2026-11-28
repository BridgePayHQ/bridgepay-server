/**
 * Places for addresses: countries, their first level (state / region /
 * county / governorate), Nigeria's 774 LGAs and Lagos's 37 LCDAs.
 *
 * Generated from vetted open data, then kept here so every app shows the
 * same lists and BridgePay can correct them:
 *  - countries and first levels, with ISO 3166-2 codes: country-state-city
 *    (npm, 3.2.1);
 *  - Nigeria's LGAs: nigerian-states-and-lgas (npm, 1.0.8), checked against
 *    the official 774 and per-state counts;
 *  - Lagos LCDAs: the 37 created by Lagos State in 2003, with the LGA each
 *    came from.
 * Where a level has no list (Ghana's districts, Kenya's sub-counties,
 * Egypt's cities, cities outside Lagos), customers type it.
 *
 * `aliases` are other spellings people use; they only help match typed or
 * older addresses, and are never shown.
 */
import type { CountryPlaces } from './places.types';

export const PLACES: CountryPlaces[] = [
  {
    "code": "NG",
    "name": "Nigeria",
    "labels": {
      "state": "State",
      "lga": "LGA",
      "city": "City / LCDA"
    },
    "states": [
      {
        "code": "NG-AB",
        "name": "Abia",
        "lgas": [
          {
            "code": "NG-AB-ABA-NORTH",
            "name": "Aba North"
          },
          {
            "code": "NG-AB-ABA-SOUTH",
            "name": "Aba South"
          },
          {
            "code": "NG-AB-AROCHUKWU",
            "name": "Arochukwu"
          },
          {
            "code": "NG-AB-BENDE",
            "name": "Bende"
          },
          {
            "code": "NG-AB-IKWUANO",
            "name": "Ikwuano"
          },
          {
            "code": "NG-AB-ISIALA-NGWA-NORTH",
            "name": "Isiala Ngwa North"
          },
          {
            "code": "NG-AB-ISIALA-NGWA-SOUTH",
            "name": "Isiala Ngwa South"
          },
          {
            "code": "NG-AB-ISUIKWUATO",
            "name": "Isuikwuato"
          },
          {
            "code": "NG-AB-OBI-NGWA",
            "name": "Obi Ngwa"
          },
          {
            "code": "NG-AB-OHAFIA",
            "name": "Ohafia"
          },
          {
            "code": "NG-AB-OSISIOMA",
            "name": "Osisioma"
          },
          {
            "code": "NG-AB-UGWUNAGBO",
            "name": "Ugwunagbo"
          },
          {
            "code": "NG-AB-UKWA-EAST",
            "name": "Ukwa East"
          },
          {
            "code": "NG-AB-UKWA-WEST",
            "name": "Ukwa West"
          },
          {
            "code": "NG-AB-UMU-NNEOCHI",
            "name": "Umu Nneochi"
          },
          {
            "code": "NG-AB-UMUAHIA-NORTH",
            "name": "Umuahia North"
          },
          {
            "code": "NG-AB-UMUAHIA-SOUTH",
            "name": "Umuahia South"
          }
        ]
      },
      {
        "code": "NG-AD",
        "name": "Adamawa",
        "lgas": [
          {
            "code": "NG-AD-DEMSA",
            "name": "Demsa"
          },
          {
            "code": "NG-AD-FUFURE",
            "name": "Fufure"
          },
          {
            "code": "NG-AD-GANYE",
            "name": "Ganye"
          },
          {
            "code": "NG-AD-GAYUK",
            "name": "Gayuk"
          },
          {
            "code": "NG-AD-GIREI",
            "name": "Girei"
          },
          {
            "code": "NG-AD-GOMBI",
            "name": "Gombi"
          },
          {
            "code": "NG-AD-HONG",
            "name": "Hong"
          },
          {
            "code": "NG-AD-JADA",
            "name": "Jada"
          },
          {
            "code": "NG-AD-LAMURDE",
            "name": "Lamurde"
          },
          {
            "code": "NG-AD-MADAGALI",
            "name": "Madagali"
          },
          {
            "code": "NG-AD-MAIHA",
            "name": "Maiha"
          },
          {
            "code": "NG-AD-MAYO-BELWA",
            "name": "Mayo Belwa"
          },
          {
            "code": "NG-AD-MICHIKA",
            "name": "Michika"
          },
          {
            "code": "NG-AD-MUBI-NORTH",
            "name": "Mubi North"
          },
          {
            "code": "NG-AD-MUBI-SOUTH",
            "name": "Mubi South"
          },
          {
            "code": "NG-AD-NUMAN",
            "name": "Numan"
          },
          {
            "code": "NG-AD-SHELLENG",
            "name": "Shelleng"
          },
          {
            "code": "NG-AD-SONG",
            "name": "Song"
          },
          {
            "code": "NG-AD-TOUNGO",
            "name": "Toungo"
          },
          {
            "code": "NG-AD-YOLA-NORTH",
            "name": "Yola North"
          },
          {
            "code": "NG-AD-YOLA-SOUTH",
            "name": "Yola South"
          }
        ]
      },
      {
        "code": "NG-AK",
        "name": "Akwa Ibom",
        "aliases": [
          "Akwa-Ibom"
        ],
        "lgas": [
          {
            "code": "NG-AK-ABAK",
            "name": "Abak"
          },
          {
            "code": "NG-AK-EASTERN-OBOLO",
            "name": "Eastern Obolo"
          },
          {
            "code": "NG-AK-EKET",
            "name": "Eket"
          },
          {
            "code": "NG-AK-ESIT-EKET",
            "name": "Esit Eket"
          },
          {
            "code": "NG-AK-ESSIEN-UDIM",
            "name": "Essien Udim"
          },
          {
            "code": "NG-AK-ETIM-EKPO",
            "name": "Etim Ekpo"
          },
          {
            "code": "NG-AK-ETINAN",
            "name": "Etinan"
          },
          {
            "code": "NG-AK-IBENO",
            "name": "Ibeno"
          },
          {
            "code": "NG-AK-IBESIKPO-ASUTAN",
            "name": "Ibesikpo Asutan"
          },
          {
            "code": "NG-AK-IBIONO-IBOM",
            "name": "Ibiono-Ibom"
          },
          {
            "code": "NG-AK-IKA",
            "name": "Ika"
          },
          {
            "code": "NG-AK-IKONO",
            "name": "Ikono"
          },
          {
            "code": "NG-AK-IKOT-ABASI",
            "name": "Ikot Abasi"
          },
          {
            "code": "NG-AK-IKOT-EKPENE",
            "name": "Ikot Ekpene"
          },
          {
            "code": "NG-AK-INI",
            "name": "Ini"
          },
          {
            "code": "NG-AK-ITU",
            "name": "Itu"
          },
          {
            "code": "NG-AK-MBO",
            "name": "Mbo"
          },
          {
            "code": "NG-AK-MKPAT-ENIN",
            "name": "Mkpat-Enin"
          },
          {
            "code": "NG-AK-NSIT-ATAI",
            "name": "Nsit-Atai"
          },
          {
            "code": "NG-AK-NSIT-IBOM",
            "name": "Nsit-Ibom"
          },
          {
            "code": "NG-AK-NSIT-UBIUM",
            "name": "Nsit-Ubium"
          },
          {
            "code": "NG-AK-OBOT-AKARA",
            "name": "Obot Akara"
          },
          {
            "code": "NG-AK-OKOBO",
            "name": "Okobo"
          },
          {
            "code": "NG-AK-ONNA",
            "name": "Onna"
          },
          {
            "code": "NG-AK-ORON",
            "name": "Oron"
          },
          {
            "code": "NG-AK-ORUK-ANAM",
            "name": "Oruk Anam"
          },
          {
            "code": "NG-AK-UDUNG-UKO",
            "name": "Udung-Uko"
          },
          {
            "code": "NG-AK-UKANAFUN",
            "name": "Ukanafun"
          },
          {
            "code": "NG-AK-URUAN",
            "name": "Uruan"
          },
          {
            "code": "NG-AK-URUE-OFFONG-ORUKO",
            "name": "Urue-Offong/Oruko"
          },
          {
            "code": "NG-AK-UYO",
            "name": "Uyo"
          }
        ]
      },
      {
        "code": "NG-AN",
        "name": "Anambra",
        "lgas": [
          {
            "code": "NG-AN-AGUATA",
            "name": "Aguata"
          },
          {
            "code": "NG-AN-ANAMBRA-EAST",
            "name": "Anambra East"
          },
          {
            "code": "NG-AN-ANAMBRA-WEST",
            "name": "Anambra West"
          },
          {
            "code": "NG-AN-ANAOCHA",
            "name": "Anaocha"
          },
          {
            "code": "NG-AN-AWKA-NORTH",
            "name": "Awka North"
          },
          {
            "code": "NG-AN-AWKA-SOUTH",
            "name": "Awka South"
          },
          {
            "code": "NG-AN-AYAMELUM",
            "name": "Ayamelum"
          },
          {
            "code": "NG-AN-DUNUKOFIA",
            "name": "Dunukofia"
          },
          {
            "code": "NG-AN-EKWUSIGO",
            "name": "Ekwusigo"
          },
          {
            "code": "NG-AN-IDEMILI-NORTH",
            "name": "Idemili North"
          },
          {
            "code": "NG-AN-IDEMILI-SOUTH",
            "name": "Idemili South"
          },
          {
            "code": "NG-AN-IHIALA",
            "name": "Ihiala"
          },
          {
            "code": "NG-AN-NJIKOKA",
            "name": "Njikoka"
          },
          {
            "code": "NG-AN-NNEWI-NORTH",
            "name": "Nnewi North"
          },
          {
            "code": "NG-AN-NNEWI-SOUTH",
            "name": "Nnewi South"
          },
          {
            "code": "NG-AN-OGBARU",
            "name": "Ogbaru"
          },
          {
            "code": "NG-AN-ONITSHA-NORTH",
            "name": "Onitsha North"
          },
          {
            "code": "NG-AN-ONITSHA-SOUTH",
            "name": "Onitsha South"
          },
          {
            "code": "NG-AN-ORUMBA-NORTH",
            "name": "Orumba North"
          },
          {
            "code": "NG-AN-ORUMBA-SOUTH",
            "name": "Orumba South"
          },
          {
            "code": "NG-AN-OYI",
            "name": "Oyi"
          }
        ]
      },
      {
        "code": "NG-BA",
        "name": "Bauchi",
        "lgas": [
          {
            "code": "NG-BA-ALKALERI",
            "name": "Alkaleri"
          },
          {
            "code": "NG-BA-BAUCHI",
            "name": "Bauchi"
          },
          {
            "code": "NG-BA-BOGORO",
            "name": "Bogoro"
          },
          {
            "code": "NG-BA-DAMBAN",
            "name": "Damban"
          },
          {
            "code": "NG-BA-DARAZO",
            "name": "Darazo"
          },
          {
            "code": "NG-BA-DASS",
            "name": "Dass"
          },
          {
            "code": "NG-BA-GAMAWA",
            "name": "Gamawa"
          },
          {
            "code": "NG-BA-GANJU-GANJUWA",
            "name": "Ganju/Ganjuwa"
          },
          {
            "code": "NG-BA-GIADE",
            "name": "Giade"
          },
          {
            "code": "NG-BA-ITAS-GADAU",
            "name": "Itas/Gadau"
          },
          {
            "code": "NG-BA-JAMA-ARE",
            "name": "Jama'are"
          },
          {
            "code": "NG-BA-KATAGUM",
            "name": "Katagum"
          },
          {
            "code": "NG-BA-KIRFI",
            "name": "Kirfi"
          },
          {
            "code": "NG-BA-MISAU",
            "name": "Misau"
          },
          {
            "code": "NG-BA-NINGI",
            "name": "Ningi"
          },
          {
            "code": "NG-BA-SHIRA",
            "name": "Shira"
          },
          {
            "code": "NG-BA-TAFAWA-BALEWA",
            "name": "Tafawa Balewa"
          },
          {
            "code": "NG-BA-TORO",
            "name": "Toro"
          },
          {
            "code": "NG-BA-WARJI",
            "name": "Warji"
          },
          {
            "code": "NG-BA-ZAKI",
            "name": "Zaki"
          }
        ]
      },
      {
        "code": "NG-BY",
        "name": "Bayelsa",
        "lgas": [
          {
            "code": "NG-BY-BRASS",
            "name": "Brass"
          },
          {
            "code": "NG-BY-EKERE-EKEREMOR",
            "name": "Ekere/Ekeremor"
          },
          {
            "code": "NG-BY-KOLOKUMA-OPOKUMA",
            "name": "Kolokuma/Opokuma"
          },
          {
            "code": "NG-BY-NEMBE",
            "name": "Nembe"
          },
          {
            "code": "NG-BY-OGBIA",
            "name": "Ogbia"
          },
          {
            "code": "NG-BY-SAGBA-SAGBAMA",
            "name": "Sagba/Sagbama"
          },
          {
            "code": "NG-BY-SOUTHERN-IJAW",
            "name": "Southern Ijaw"
          },
          {
            "code": "NG-BY-YENAGOA",
            "name": "Yenagoa"
          }
        ]
      },
      {
        "code": "NG-BE",
        "name": "Benue",
        "lgas": [
          {
            "code": "NG-BE-ADO",
            "name": "Ado"
          },
          {
            "code": "NG-BE-AGATU",
            "name": "Agatu"
          },
          {
            "code": "NG-BE-APA",
            "name": "Apa"
          },
          {
            "code": "NG-BE-BURUKU",
            "name": "Buruku"
          },
          {
            "code": "NG-BE-GBOKO",
            "name": "Gboko"
          },
          {
            "code": "NG-BE-GUMA",
            "name": "Guma"
          },
          {
            "code": "NG-BE-GWER-EAST",
            "name": "Gwer East"
          },
          {
            "code": "NG-BE-GWER-WEST",
            "name": "Gwer West"
          },
          {
            "code": "NG-BE-KATSINA-ALA",
            "name": "Katsina-Ala"
          },
          {
            "code": "NG-BE-KONSHISHA",
            "name": "Konshisha"
          },
          {
            "code": "NG-BE-KWANDE",
            "name": "Kwande"
          },
          {
            "code": "NG-BE-LOGO",
            "name": "Logo"
          },
          {
            "code": "NG-BE-MAKURDI",
            "name": "Makurdi"
          },
          {
            "code": "NG-BE-OBI",
            "name": "Obi"
          },
          {
            "code": "NG-BE-OGBADIBO",
            "name": "Ogbadibo"
          },
          {
            "code": "NG-BE-OHIMINI",
            "name": "Ohimini"
          },
          {
            "code": "NG-BE-OJU",
            "name": "Oju"
          },
          {
            "code": "NG-BE-OKPOKWU",
            "name": "Okpokwu"
          },
          {
            "code": "NG-BE-OTURKPO",
            "name": "Oturkpo"
          },
          {
            "code": "NG-BE-TARKA",
            "name": "Tarka"
          },
          {
            "code": "NG-BE-UKUM",
            "name": "Ukum"
          },
          {
            "code": "NG-BE-USHONGO",
            "name": "Ushongo"
          },
          {
            "code": "NG-BE-VANDEIKYA",
            "name": "Vandeikya"
          }
        ]
      },
      {
        "code": "NG-BO",
        "name": "Borno",
        "lgas": [
          {
            "code": "NG-BO-ABADAM",
            "name": "Abadam"
          },
          {
            "code": "NG-BO-ASKIRA-UBA",
            "name": "Askira/Uba"
          },
          {
            "code": "NG-BO-BAMA",
            "name": "Bama"
          },
          {
            "code": "NG-BO-BAYO",
            "name": "Bayo"
          },
          {
            "code": "NG-BO-BIU",
            "name": "Biu"
          },
          {
            "code": "NG-BO-CHIBOK",
            "name": "Chibok"
          },
          {
            "code": "NG-BO-DAMBOA",
            "name": "Damboa"
          },
          {
            "code": "NG-BO-DIKWA",
            "name": "Dikwa"
          },
          {
            "code": "NG-BO-GUBIO",
            "name": "Gubio"
          },
          {
            "code": "NG-BO-GUZAMALA",
            "name": "Guzamala"
          },
          {
            "code": "NG-BO-GWOZA",
            "name": "Gwoza"
          },
          {
            "code": "NG-BO-HAWUL",
            "name": "Hawul"
          },
          {
            "code": "NG-BO-JERE",
            "name": "Jere"
          },
          {
            "code": "NG-BO-KAGA",
            "name": "Kaga"
          },
          {
            "code": "NG-BO-KALA-BALGE",
            "name": "Kala/Balge"
          },
          {
            "code": "NG-BO-KONDUGA",
            "name": "Konduga"
          },
          {
            "code": "NG-BO-KUKAWA",
            "name": "Kukawa"
          },
          {
            "code": "NG-BO-KWAYA-KUSAR",
            "name": "Kwaya Kusar"
          },
          {
            "code": "NG-BO-MAFA",
            "name": "Mafa"
          },
          {
            "code": "NG-BO-MAGUMERI",
            "name": "Magumeri"
          },
          {
            "code": "NG-BO-MAIDUGURI",
            "name": "Maiduguri"
          },
          {
            "code": "NG-BO-MARTE",
            "name": "Marte"
          },
          {
            "code": "NG-BO-MOBBAR",
            "name": "Mobbar"
          },
          {
            "code": "NG-BO-MONGUNO",
            "name": "Monguno"
          },
          {
            "code": "NG-BO-NGALA",
            "name": "Ngala"
          },
          {
            "code": "NG-BO-NGANZAI",
            "name": "Nganzai"
          },
          {
            "code": "NG-BO-SHANI",
            "name": "Shani"
          }
        ]
      },
      {
        "code": "NG-CR",
        "name": "Cross River",
        "aliases": [
          "Cross-River"
        ],
        "lgas": [
          {
            "code": "NG-CR-ABI",
            "name": "Abi"
          },
          {
            "code": "NG-CR-AKAMKPA",
            "name": "Akamkpa"
          },
          {
            "code": "NG-CR-AKPABUYO",
            "name": "Akpabuyo"
          },
          {
            "code": "NG-CR-BAKASSI",
            "name": "Bakassi"
          },
          {
            "code": "NG-CR-BEKWARRA",
            "name": "Bekwarra"
          },
          {
            "code": "NG-CR-BIASE",
            "name": "Biase"
          },
          {
            "code": "NG-CR-BOKI",
            "name": "Boki"
          },
          {
            "code": "NG-CR-CALABAR-MUNICIPAL",
            "name": "Calabar Municipal"
          },
          {
            "code": "NG-CR-CALABAR-SOUTH",
            "name": "Calabar South"
          },
          {
            "code": "NG-CR-ETUNG",
            "name": "Etung"
          },
          {
            "code": "NG-CR-IKOM",
            "name": "Ikom"
          },
          {
            "code": "NG-CR-OBANLIKU",
            "name": "Obanliku"
          },
          {
            "code": "NG-CR-OBUBRA",
            "name": "Obubra"
          },
          {
            "code": "NG-CR-OBUDU",
            "name": "Obudu"
          },
          {
            "code": "NG-CR-ODUKPANI",
            "name": "Odukpani"
          },
          {
            "code": "NG-CR-OGOJA",
            "name": "Ogoja"
          },
          {
            "code": "NG-CR-YAKUUR",
            "name": "Yakuur"
          },
          {
            "code": "NG-CR-YALA",
            "name": "Yala"
          }
        ]
      },
      {
        "code": "NG-DE",
        "name": "Delta",
        "lgas": [
          {
            "code": "NG-DE-ANIOCHA-NORTH",
            "name": "Aniocha North"
          },
          {
            "code": "NG-DE-ANIOCHA-SOUTH",
            "name": "Aniocha South"
          },
          {
            "code": "NG-DE-BOMADI",
            "name": "Bomadi"
          },
          {
            "code": "NG-DE-BURUTU",
            "name": "Burutu"
          },
          {
            "code": "NG-DE-ETHIOPE-EAST",
            "name": "Ethiope East"
          },
          {
            "code": "NG-DE-ETHIOPE-WEST",
            "name": "Ethiope West"
          },
          {
            "code": "NG-DE-IKA-NORTH-EAST",
            "name": "Ika North East"
          },
          {
            "code": "NG-DE-IKA-SOUTH",
            "name": "Ika South"
          },
          {
            "code": "NG-DE-ISOKO-NORTH",
            "name": "Isoko North"
          },
          {
            "code": "NG-DE-ISOKO-SOUTH",
            "name": "Isoko South"
          },
          {
            "code": "NG-DE-NDOKWA-EAST",
            "name": "Ndokwa East"
          },
          {
            "code": "NG-DE-NDOKWA-WEST",
            "name": "Ndokwa West"
          },
          {
            "code": "NG-DE-OKPE",
            "name": "Okpe"
          },
          {
            "code": "NG-DE-OSHIMILI-NORTH",
            "name": "Oshimili North"
          },
          {
            "code": "NG-DE-OSHIMILI-SOUTH",
            "name": "Oshimili South"
          },
          {
            "code": "NG-DE-PATANI",
            "name": "Patani"
          },
          {
            "code": "NG-DE-SAPELE",
            "name": "Sapele"
          },
          {
            "code": "NG-DE-UDU",
            "name": "Udu"
          },
          {
            "code": "NG-DE-UGHELLI-NORTH",
            "name": "Ughelli North"
          },
          {
            "code": "NG-DE-UGHELLI-SOUTH",
            "name": "Ughelli South"
          },
          {
            "code": "NG-DE-UKWUANI",
            "name": "Ukwuani"
          },
          {
            "code": "NG-DE-UVWIE",
            "name": "Uvwie"
          },
          {
            "code": "NG-DE-WARRI-NORTH",
            "name": "Warri North"
          },
          {
            "code": "NG-DE-WARRI-SOUTH",
            "name": "Warri South"
          },
          {
            "code": "NG-DE-WARRI-SOUTH-WEST",
            "name": "Warri South West"
          }
        ]
      },
      {
        "code": "NG-EB",
        "name": "Ebonyi",
        "lgas": [
          {
            "code": "NG-EB-ABAKALIKI",
            "name": "Abakaliki"
          },
          {
            "code": "NG-EB-AFIKPO-NORTH",
            "name": "Afikpo North"
          },
          {
            "code": "NG-EB-AFIKPO-SOUTH",
            "name": "Afikpo South"
          },
          {
            "code": "NG-EB-EBONYI",
            "name": "Ebonyi"
          },
          {
            "code": "NG-EB-EZZA-NORTH",
            "name": "Ezza North"
          },
          {
            "code": "NG-EB-EZZA-SOUTH",
            "name": "Ezza South"
          },
          {
            "code": "NG-EB-IKWO",
            "name": "Ikwo"
          },
          {
            "code": "NG-EB-ISHIELU",
            "name": "Ishielu"
          },
          {
            "code": "NG-EB-IVO",
            "name": "Ivo"
          },
          {
            "code": "NG-EB-IZZI",
            "name": "Izzi"
          },
          {
            "code": "NG-EB-OHAOZARA",
            "name": "Ohaozara"
          },
          {
            "code": "NG-EB-OHAUKWU",
            "name": "Ohaukwu"
          },
          {
            "code": "NG-EB-ONICHA",
            "name": "Onicha"
          }
        ]
      },
      {
        "code": "NG-ED",
        "name": "Edo",
        "lgas": [
          {
            "code": "NG-ED-AKOKO-EDO",
            "name": "Akoko-Edo"
          },
          {
            "code": "NG-ED-EGOR",
            "name": "Egor"
          },
          {
            "code": "NG-ED-ESAN-CENTRAL",
            "name": "Esan Central"
          },
          {
            "code": "NG-ED-ESAN-NORTH-EAST",
            "name": "Esan North-East"
          },
          {
            "code": "NG-ED-ESAN-SOUTH-EAST",
            "name": "Esan South-East"
          },
          {
            "code": "NG-ED-ESAN-WEST",
            "name": "Esan West"
          },
          {
            "code": "NG-ED-ETSAKO-CENTRAL",
            "name": "Etsako Central"
          },
          {
            "code": "NG-ED-ETSAKO-EAST",
            "name": "Etsako East"
          },
          {
            "code": "NG-ED-ETSAKO-WEST",
            "name": "Etsako West"
          },
          {
            "code": "NG-ED-IGUEBEN",
            "name": "Igueben"
          },
          {
            "code": "NG-ED-IKPOBA-OKHA",
            "name": "Ikpoba Okha"
          },
          {
            "code": "NG-ED-OREDO",
            "name": "Oredo"
          },
          {
            "code": "NG-ED-ORHIONMWON",
            "name": "Orhionmwon"
          },
          {
            "code": "NG-ED-OVIA-NORTH-EAST",
            "name": "Ovia North-East"
          },
          {
            "code": "NG-ED-OVIA-SOUTH-WEST",
            "name": "Ovia South-West"
          },
          {
            "code": "NG-ED-OWAN-EAST",
            "name": "Owan East"
          },
          {
            "code": "NG-ED-OWAN-WEST",
            "name": "Owan West"
          },
          {
            "code": "NG-ED-UHUNMWONDE",
            "name": "Uhunmwonde"
          }
        ]
      },
      {
        "code": "NG-EK",
        "name": "Ekiti",
        "lgas": [
          {
            "code": "NG-EK-ADO-EKITI",
            "name": "Ado Ekiti"
          },
          {
            "code": "NG-EK-EFON",
            "name": "Efon"
          },
          {
            "code": "NG-EK-EKITI-EAST",
            "name": "Ekiti East"
          },
          {
            "code": "NG-EK-EKITI-SOUTH-WEST",
            "name": "Ekiti South-West"
          },
          {
            "code": "NG-EK-EKITI-WEST",
            "name": "Ekiti West"
          },
          {
            "code": "NG-EK-EMURE",
            "name": "Emure"
          },
          {
            "code": "NG-EK-GBONYIN",
            "name": "Gbonyin"
          },
          {
            "code": "NG-EK-IDO-OSI",
            "name": "Ido Osi"
          },
          {
            "code": "NG-EK-IJERO",
            "name": "Ijero"
          },
          {
            "code": "NG-EK-IKERE",
            "name": "Ikere"
          },
          {
            "code": "NG-EK-IKOLE",
            "name": "Ikole"
          },
          {
            "code": "NG-EK-ILEJEMEJE",
            "name": "Ilejemeje"
          },
          {
            "code": "NG-EK-IREPODUN-IFELODUN",
            "name": "Irepodun/Ifelodun"
          },
          {
            "code": "NG-EK-ISE-ORUN",
            "name": "Ise/Orun"
          },
          {
            "code": "NG-EK-MOBA",
            "name": "Moba"
          },
          {
            "code": "NG-EK-OYE",
            "name": "Oye"
          }
        ]
      },
      {
        "code": "NG-EN",
        "name": "Enugu",
        "lgas": [
          {
            "code": "NG-EN-ANINRI",
            "name": "Aninri"
          },
          {
            "code": "NG-EN-AWGU",
            "name": "Awgu"
          },
          {
            "code": "NG-EN-ENUGU-EAST",
            "name": "Enugu East"
          },
          {
            "code": "NG-EN-ENUGU-NORTH",
            "name": "Enugu North"
          },
          {
            "code": "NG-EN-ENUGU-SOUTH",
            "name": "Enugu South"
          },
          {
            "code": "NG-EN-EZEAGU",
            "name": "Ezeagu"
          },
          {
            "code": "NG-EN-IGBO-ETITI",
            "name": "Igbo Etiti"
          },
          {
            "code": "NG-EN-IGBO-EZE-NORTH",
            "name": "Igbo Eze North"
          },
          {
            "code": "NG-EN-IGBO-EZE-SOUTH",
            "name": "Igbo Eze South"
          },
          {
            "code": "NG-EN-ISI-UZO",
            "name": "Isi Uzo"
          },
          {
            "code": "NG-EN-NKANU-EAST",
            "name": "Nkanu East"
          },
          {
            "code": "NG-EN-NKANU-WEST",
            "name": "Nkanu West"
          },
          {
            "code": "NG-EN-NSUKKA",
            "name": "Nsukka"
          },
          {
            "code": "NG-EN-OJI-RIVER",
            "name": "Oji River"
          },
          {
            "code": "NG-EN-UDENU",
            "name": "Udenu"
          },
          {
            "code": "NG-EN-UDI",
            "name": "Udi"
          },
          {
            "code": "NG-EN-UZO-UWANI",
            "name": "Uzo-Uwani"
          }
        ]
      },
      {
        "code": "NG-FC",
        "name": "Federal Capital Territory",
        "aliases": [
          "FCT",
          "Abuja",
          "FCT Abuja",
          "Abuja FCT",
          "Federal Capital Territory Abuja"
        ],
        "lgas": [
          {
            "code": "NG-FC-ABAJI",
            "name": "Abaji"
          },
          {
            "code": "NG-FC-ABUJA-MUNICIPAL-AREA-COUNCIL",
            "name": "Abuja Municipal Area Council",
            "aliases": [
              "AMAC",
              "Abuja Municipal"
            ]
          },
          {
            "code": "NG-FC-BWARI",
            "name": "Bwari"
          },
          {
            "code": "NG-FC-GWAGWALADA",
            "name": "Gwagwalada"
          },
          {
            "code": "NG-FC-KUJE",
            "name": "Kuje"
          },
          {
            "code": "NG-FC-KWALI",
            "name": "Kwali"
          }
        ]
      },
      {
        "code": "NG-GO",
        "name": "Gombe",
        "lgas": [
          {
            "code": "NG-GO-AKKO",
            "name": "Akko"
          },
          {
            "code": "NG-GO-BALANGA",
            "name": "Balanga"
          },
          {
            "code": "NG-GO-BILLIRI",
            "name": "Billiri"
          },
          {
            "code": "NG-GO-DUKKU",
            "name": "Dukku"
          },
          {
            "code": "NG-GO-FUNAKAYE",
            "name": "Funakaye"
          },
          {
            "code": "NG-GO-GOMBE",
            "name": "Gombe"
          },
          {
            "code": "NG-GO-KALTUNGO",
            "name": "Kaltungo"
          },
          {
            "code": "NG-GO-KWAMI",
            "name": "Kwami"
          },
          {
            "code": "NG-GO-NAFADA",
            "name": "Nafada"
          },
          {
            "code": "NG-GO-SHONGOM",
            "name": "Shongom"
          },
          {
            "code": "NG-GO-YAMALTU-DEBA",
            "name": "Yamaltu/Deba"
          }
        ]
      },
      {
        "code": "NG-IM",
        "name": "Imo",
        "lgas": [
          {
            "code": "NG-IM-ABOH-MBAISE",
            "name": "Aboh Mbaise"
          },
          {
            "code": "NG-IM-AHIAZU-MBAISE",
            "name": "Ahiazu Mbaise"
          },
          {
            "code": "NG-IM-EHIME-MBANO",
            "name": "Ehime Mbano"
          },
          {
            "code": "NG-IM-EZINIHITTE",
            "name": "Ezinihitte"
          },
          {
            "code": "NG-IM-IDEATO-NORTH",
            "name": "Ideato North"
          },
          {
            "code": "NG-IM-IDEATO-SOUTH",
            "name": "Ideato South"
          },
          {
            "code": "NG-IM-IHITTE-UBOMA",
            "name": "Ihitte/Uboma"
          },
          {
            "code": "NG-IM-IKEDURU",
            "name": "Ikeduru"
          },
          {
            "code": "NG-IM-ISIALA-MBANO",
            "name": "Isiala Mbano"
          },
          {
            "code": "NG-IM-ISU",
            "name": "Isu"
          },
          {
            "code": "NG-IM-MBAITOLI",
            "name": "Mbaitoli"
          },
          {
            "code": "NG-IM-NGOR-OKPALA",
            "name": "Ngor Okpala"
          },
          {
            "code": "NG-IM-NJABA",
            "name": "Njaba"
          },
          {
            "code": "NG-IM-NKWERRE",
            "name": "Nkwerre"
          },
          {
            "code": "NG-IM-NWANGELE",
            "name": "Nwangele"
          },
          {
            "code": "NG-IM-OBOWO",
            "name": "Obowo"
          },
          {
            "code": "NG-IM-OGUTA",
            "name": "Oguta"
          },
          {
            "code": "NG-IM-OHAJI-EGBEMA",
            "name": "Ohaji/Egbema"
          },
          {
            "code": "NG-IM-OKIGWE",
            "name": "Okigwe"
          },
          {
            "code": "NG-IM-ORLU",
            "name": "Orlu"
          },
          {
            "code": "NG-IM-ORSU",
            "name": "Orsu"
          },
          {
            "code": "NG-IM-ORU-EAST",
            "name": "Oru East"
          },
          {
            "code": "NG-IM-ORU-WEST",
            "name": "Oru West"
          },
          {
            "code": "NG-IM-OWERRI-MUNICIPAL",
            "name": "Owerri Municipal"
          },
          {
            "code": "NG-IM-OWERRI-NORTH",
            "name": "Owerri North"
          },
          {
            "code": "NG-IM-OWERRI-WEST",
            "name": "Owerri West"
          },
          {
            "code": "NG-IM-UNUIMO",
            "name": "Unuimo"
          }
        ]
      },
      {
        "code": "NG-JI",
        "name": "Jigawa",
        "lgas": [
          {
            "code": "NG-JI-AUYO",
            "name": "Auyo"
          },
          {
            "code": "NG-JI-BABURA",
            "name": "Babura"
          },
          {
            "code": "NG-JI-BIRINIWA",
            "name": "Biriniwa"
          },
          {
            "code": "NG-JI-BIRNIN-KUDU",
            "name": "Birnin Kudu"
          },
          {
            "code": "NG-JI-BUJI",
            "name": "Buji"
          },
          {
            "code": "NG-JI-DUTSE",
            "name": "Dutse"
          },
          {
            "code": "NG-JI-GAGARAWA",
            "name": "Gagarawa"
          },
          {
            "code": "NG-JI-GARKI",
            "name": "Garki"
          },
          {
            "code": "NG-JI-GUMEL",
            "name": "Gumel"
          },
          {
            "code": "NG-JI-GURI",
            "name": "Guri"
          },
          {
            "code": "NG-JI-GWARAM",
            "name": "Gwaram"
          },
          {
            "code": "NG-JI-GWIWA",
            "name": "Gwiwa"
          },
          {
            "code": "NG-JI-HADEJIA",
            "name": "Hadejia"
          },
          {
            "code": "NG-JI-JAHUN",
            "name": "Jahun"
          },
          {
            "code": "NG-JI-KAFIN-HAUSA",
            "name": "Kafin Hausa"
          },
          {
            "code": "NG-JI-KAUGAMA",
            "name": "Kaugama"
          },
          {
            "code": "NG-JI-KAZAURE",
            "name": "Kazaure"
          },
          {
            "code": "NG-JI-KIRI-KASAMA",
            "name": "Kiri Kasama"
          },
          {
            "code": "NG-JI-KIYAWA",
            "name": "Kiyawa"
          },
          {
            "code": "NG-JI-MAIGATARI",
            "name": "Maigatari"
          },
          {
            "code": "NG-JI-MALAM-MADORI",
            "name": "Malam Madori"
          },
          {
            "code": "NG-JI-MIGA",
            "name": "Miga"
          },
          {
            "code": "NG-JI-RINGIM",
            "name": "Ringim"
          },
          {
            "code": "NG-JI-RONI",
            "name": "Roni"
          },
          {
            "code": "NG-JI-SULE-TANKARKAR",
            "name": "Sule Tankarkar"
          },
          {
            "code": "NG-JI-TAURA",
            "name": "Taura"
          },
          {
            "code": "NG-JI-YANKWASHI",
            "name": "Yankwashi"
          }
        ]
      },
      {
        "code": "NG-KD",
        "name": "Kaduna",
        "lgas": [
          {
            "code": "NG-KD-BIRNIN-GWARI",
            "name": "Birnin Gwari"
          },
          {
            "code": "NG-KD-CHIKUN",
            "name": "Chikun"
          },
          {
            "code": "NG-KD-GIWA",
            "name": "Giwa"
          },
          {
            "code": "NG-KD-IGABI",
            "name": "Igabi"
          },
          {
            "code": "NG-KD-IKARA",
            "name": "Ikara"
          },
          {
            "code": "NG-KD-JABA",
            "name": "Jaba"
          },
          {
            "code": "NG-KD-JEMA-A",
            "name": "Jema'a"
          },
          {
            "code": "NG-KD-KACHIA",
            "name": "Kachia"
          },
          {
            "code": "NG-KD-KADUNA-NORTH",
            "name": "Kaduna North"
          },
          {
            "code": "NG-KD-KADUNA-SOUTH",
            "name": "Kaduna South"
          },
          {
            "code": "NG-KD-KAGARKO",
            "name": "Kagarko"
          },
          {
            "code": "NG-KD-KAJURU",
            "name": "Kajuru"
          },
          {
            "code": "NG-KD-KAURA",
            "name": "Kaura"
          },
          {
            "code": "NG-KD-KAURU",
            "name": "Kauru"
          },
          {
            "code": "NG-KD-KUBAU",
            "name": "Kubau"
          },
          {
            "code": "NG-KD-KUDAN",
            "name": "Kudan"
          },
          {
            "code": "NG-KD-LERE",
            "name": "Lere"
          },
          {
            "code": "NG-KD-MAKARFI",
            "name": "Makarfi"
          },
          {
            "code": "NG-KD-SABON-GARI",
            "name": "Sabon Gari"
          },
          {
            "code": "NG-KD-SANGA",
            "name": "Sanga"
          },
          {
            "code": "NG-KD-SOBA",
            "name": "Soba"
          },
          {
            "code": "NG-KD-ZANGON-KATAF",
            "name": "Zangon Kataf"
          },
          {
            "code": "NG-KD-ZARIA",
            "name": "Zaria"
          }
        ]
      },
      {
        "code": "NG-KN",
        "name": "Kano",
        "lgas": [
          {
            "code": "NG-KN-AJINGI",
            "name": "Ajingi"
          },
          {
            "code": "NG-KN-ALBASU",
            "name": "Albasu"
          },
          {
            "code": "NG-KN-BAGWAI",
            "name": "Bagwai"
          },
          {
            "code": "NG-KN-BEBEJI",
            "name": "Bebeji"
          },
          {
            "code": "NG-KN-BICHI",
            "name": "Bichi"
          },
          {
            "code": "NG-KN-BUNKURE",
            "name": "Bunkure"
          },
          {
            "code": "NG-KN-DALA",
            "name": "Dala"
          },
          {
            "code": "NG-KN-DAMBATTA",
            "name": "Dambatta"
          },
          {
            "code": "NG-KN-DAWAKIN-KUDU",
            "name": "Dawakin Kudu"
          },
          {
            "code": "NG-KN-DAWAKIN-TOFA",
            "name": "Dawakin Tofa"
          },
          {
            "code": "NG-KN-DOGUWA",
            "name": "Doguwa"
          },
          {
            "code": "NG-KN-FAGGE",
            "name": "Fagge"
          },
          {
            "code": "NG-KN-GABASAWA",
            "name": "Gabasawa"
          },
          {
            "code": "NG-KN-GARKO",
            "name": "Garko"
          },
          {
            "code": "NG-KN-GARUN-MALLAM",
            "name": "Garun Mallam"
          },
          {
            "code": "NG-KN-GAYA",
            "name": "Gaya"
          },
          {
            "code": "NG-KN-GEZAWA",
            "name": "Gezawa"
          },
          {
            "code": "NG-KN-GWALE",
            "name": "Gwale"
          },
          {
            "code": "NG-KN-GWARZO",
            "name": "Gwarzo"
          },
          {
            "code": "NG-KN-KABO",
            "name": "Kabo"
          },
          {
            "code": "NG-KN-KANO-MUNICIPAL",
            "name": "Kano Municipal"
          },
          {
            "code": "NG-KN-KARAYE",
            "name": "Karaye"
          },
          {
            "code": "NG-KN-KIBIYA",
            "name": "Kibiya"
          },
          {
            "code": "NG-KN-KIRU",
            "name": "Kiru"
          },
          {
            "code": "NG-KN-KUMBOTSO",
            "name": "Kumbotso"
          },
          {
            "code": "NG-KN-KUNCHI",
            "name": "Kunchi"
          },
          {
            "code": "NG-KN-KURA",
            "name": "Kura"
          },
          {
            "code": "NG-KN-MADOBI",
            "name": "Madobi"
          },
          {
            "code": "NG-KN-MAKODA",
            "name": "Makoda"
          },
          {
            "code": "NG-KN-MINJIBIR",
            "name": "Minjibir"
          },
          {
            "code": "NG-KN-NASARAWA",
            "name": "Nasarawa"
          },
          {
            "code": "NG-KN-RANO",
            "name": "Rano"
          },
          {
            "code": "NG-KN-RIMIN-GADO",
            "name": "Rimin Gado"
          },
          {
            "code": "NG-KN-ROGO",
            "name": "Rogo"
          },
          {
            "code": "NG-KN-SHANONO",
            "name": "Shanono"
          },
          {
            "code": "NG-KN-SUMAILA",
            "name": "Sumaila"
          },
          {
            "code": "NG-KN-TAKAI",
            "name": "Takai"
          },
          {
            "code": "NG-KN-TARAUNI",
            "name": "Tarauni"
          },
          {
            "code": "NG-KN-TOFA",
            "name": "Tofa"
          },
          {
            "code": "NG-KN-TSANYAWA",
            "name": "Tsanyawa"
          },
          {
            "code": "NG-KN-TUDUN-WADA",
            "name": "Tudun Wada"
          },
          {
            "code": "NG-KN-UNGOGO",
            "name": "Ungogo"
          },
          {
            "code": "NG-KN-WARAWA",
            "name": "Warawa"
          },
          {
            "code": "NG-KN-WUDIL",
            "name": "Wudil"
          }
        ]
      },
      {
        "code": "NG-KT",
        "name": "Katsina",
        "aliases": [
          "Kastina"
        ],
        "lgas": [
          {
            "code": "NG-KT-BAKORI",
            "name": "Bakori"
          },
          {
            "code": "NG-KT-BATAGARAWA",
            "name": "Batagarawa"
          },
          {
            "code": "NG-KT-BATSARI",
            "name": "Batsari"
          },
          {
            "code": "NG-KT-BAURE",
            "name": "Baure"
          },
          {
            "code": "NG-KT-BINDAWA",
            "name": "Bindawa"
          },
          {
            "code": "NG-KT-CHARANCHI",
            "name": "Charanchi"
          },
          {
            "code": "NG-KT-DAN-MUSA",
            "name": "Dan Musa"
          },
          {
            "code": "NG-KT-DANDUME",
            "name": "Dandume"
          },
          {
            "code": "NG-KT-DANJA",
            "name": "Danja"
          },
          {
            "code": "NG-KT-DAURA",
            "name": "Daura"
          },
          {
            "code": "NG-KT-DUTSI",
            "name": "Dutsi"
          },
          {
            "code": "NG-KT-DUTSIN-MA",
            "name": "Dutsin Ma"
          },
          {
            "code": "NG-KT-FASKARI",
            "name": "Faskari"
          },
          {
            "code": "NG-KT-FUNTUA",
            "name": "Funtua"
          },
          {
            "code": "NG-KT-INGAWA",
            "name": "Ingawa"
          },
          {
            "code": "NG-KT-JIBIA",
            "name": "Jibia"
          },
          {
            "code": "NG-KT-KAFUR",
            "name": "Kafur"
          },
          {
            "code": "NG-KT-KAITA",
            "name": "Kaita"
          },
          {
            "code": "NG-KT-KANKARA",
            "name": "Kankara"
          },
          {
            "code": "NG-KT-KANKIA",
            "name": "Kankia"
          },
          {
            "code": "NG-KT-KATSINA",
            "name": "Katsina"
          },
          {
            "code": "NG-KT-KURFI",
            "name": "Kurfi"
          },
          {
            "code": "NG-KT-KUSADA",
            "name": "Kusada"
          },
          {
            "code": "NG-KT-MAI-ADUA",
            "name": "Mai'Adua"
          },
          {
            "code": "NG-KT-MALUMFASHI",
            "name": "Malumfashi"
          },
          {
            "code": "NG-KT-MANI",
            "name": "Mani"
          },
          {
            "code": "NG-KT-MASHI",
            "name": "Mashi"
          },
          {
            "code": "NG-KT-MATAZU",
            "name": "Matazu"
          },
          {
            "code": "NG-KT-MUSAWA",
            "name": "Musawa"
          },
          {
            "code": "NG-KT-RIMI",
            "name": "Rimi"
          },
          {
            "code": "NG-KT-SABUWA",
            "name": "Sabuwa"
          },
          {
            "code": "NG-KT-SAFANA",
            "name": "Safana"
          },
          {
            "code": "NG-KT-SANDA-SANDAMU",
            "name": "Sanda/Sandamu"
          },
          {
            "code": "NG-KT-ZANGO",
            "name": "Zango"
          }
        ]
      },
      {
        "code": "NG-KE",
        "name": "Kebbi",
        "lgas": [
          {
            "code": "NG-KE-ALEIRO",
            "name": "Aleiro"
          },
          {
            "code": "NG-KE-AREWA",
            "name": "Arewa"
          },
          {
            "code": "NG-KE-ARGUNGU",
            "name": "Argungu"
          },
          {
            "code": "NG-KE-AUGIE",
            "name": "Augie"
          },
          {
            "code": "NG-KE-BAGUDO",
            "name": "Bagudo"
          },
          {
            "code": "NG-KE-BIRNIN-KEBBI",
            "name": "Birnin Kebbi"
          },
          {
            "code": "NG-KE-BUNZA",
            "name": "Bunza"
          },
          {
            "code": "NG-KE-DANDI",
            "name": "Dandi"
          },
          {
            "code": "NG-KE-DANKO-WASAGU",
            "name": "Danko-Wasagu"
          },
          {
            "code": "NG-KE-FAKAI",
            "name": "Fakai"
          },
          {
            "code": "NG-KE-GWANDU",
            "name": "Gwandu"
          },
          {
            "code": "NG-KE-JEGA",
            "name": "Jega"
          },
          {
            "code": "NG-KE-KALGO",
            "name": "Kalgo"
          },
          {
            "code": "NG-KE-KOKO-BESSE",
            "name": "Koko/Besse"
          },
          {
            "code": "NG-KE-MAIYA-MAIYAMA",
            "name": "Maiya/Maiyama"
          },
          {
            "code": "NG-KE-NGASKI",
            "name": "Ngaski"
          },
          {
            "code": "NG-KE-SAKABA",
            "name": "Sakaba"
          },
          {
            "code": "NG-KE-SHANGA",
            "name": "Shanga"
          },
          {
            "code": "NG-KE-SURU",
            "name": "Suru"
          },
          {
            "code": "NG-KE-YAURI",
            "name": "Yauri"
          },
          {
            "code": "NG-KE-ZURU",
            "name": "Zuru"
          }
        ]
      },
      {
        "code": "NG-KO",
        "name": "Kogi",
        "lgas": [
          {
            "code": "NG-KO-ADAVI",
            "name": "Adavi"
          },
          {
            "code": "NG-KO-AJAOKUTA",
            "name": "Ajaokuta"
          },
          {
            "code": "NG-KO-ANKPA",
            "name": "Ankpa"
          },
          {
            "code": "NG-KO-BASSA",
            "name": "Bassa"
          },
          {
            "code": "NG-KO-DEKINA",
            "name": "Dekina"
          },
          {
            "code": "NG-KO-IBAJI",
            "name": "Ibaji"
          },
          {
            "code": "NG-KO-IDAH",
            "name": "Idah"
          },
          {
            "code": "NG-KO-IGALAMELA-ODOLU",
            "name": "Igalamela Odolu"
          },
          {
            "code": "NG-KO-IJUMU",
            "name": "Ijumu"
          },
          {
            "code": "NG-KO-KABBA-BUNU",
            "name": "Kabba/Bunu"
          },
          {
            "code": "NG-KO-KOGI",
            "name": "Kogi"
          },
          {
            "code": "NG-KO-LOKOJA",
            "name": "Lokoja"
          },
          {
            "code": "NG-KO-MOPA-MURO",
            "name": "Mopa Muro"
          },
          {
            "code": "NG-KO-OFU",
            "name": "Ofu"
          },
          {
            "code": "NG-KO-OGORI-MAGONGO",
            "name": "Ogori/Magongo"
          },
          {
            "code": "NG-KO-OKEHI",
            "name": "Okehi"
          },
          {
            "code": "NG-KO-OKENE",
            "name": "Okene"
          },
          {
            "code": "NG-KO-OLAMABORO",
            "name": "Olamaboro"
          },
          {
            "code": "NG-KO-OMALA",
            "name": "Omala"
          },
          {
            "code": "NG-KO-YAGBA-EAST",
            "name": "Yagba East"
          },
          {
            "code": "NG-KO-YAGBA-WEST",
            "name": "Yagba West"
          }
        ]
      },
      {
        "code": "NG-KW",
        "name": "Kwara",
        "lgas": [
          {
            "code": "NG-KW-ASA",
            "name": "Asa"
          },
          {
            "code": "NG-KW-BARUTEN",
            "name": "Baruten"
          },
          {
            "code": "NG-KW-EDU",
            "name": "Edu"
          },
          {
            "code": "NG-KW-EKITI",
            "name": "Ekiti"
          },
          {
            "code": "NG-KW-IFELODUN",
            "name": "Ifelodun"
          },
          {
            "code": "NG-KW-ILORIN-EAST",
            "name": "Ilorin East"
          },
          {
            "code": "NG-KW-ILORIN-SOUTH",
            "name": "Ilorin South"
          },
          {
            "code": "NG-KW-ILORIN-WEST",
            "name": "Ilorin West"
          },
          {
            "code": "NG-KW-IREPODUN",
            "name": "Irepodun"
          },
          {
            "code": "NG-KW-ISIN",
            "name": "Isin"
          },
          {
            "code": "NG-KW-KAIAMA",
            "name": "Kaiama"
          },
          {
            "code": "NG-KW-MORO",
            "name": "Moro"
          },
          {
            "code": "NG-KW-OFFA",
            "name": "Offa"
          },
          {
            "code": "NG-KW-OKE-ERO",
            "name": "Oke Ero"
          },
          {
            "code": "NG-KW-OYUN",
            "name": "Oyun"
          },
          {
            "code": "NG-KW-PATEGI",
            "name": "Pategi"
          }
        ]
      },
      {
        "code": "NG-LA",
        "name": "Lagos",
        "lgas": [
          {
            "code": "NG-LA-AGEGE",
            "name": "Agege",
            "cities": [
              {
                "code": "NG-LA-AGEGE-AGEGE",
                "name": "Agege"
              },
              {
                "code": "NG-LA-AGEGE-ORILE-AGEGE",
                "name": "Orile Agege"
              }
            ]
          },
          {
            "code": "NG-LA-AJEROMI-IFELODUN",
            "name": "Ajeromi-Ifelodun",
            "aliases": [
              "Ajeromi Ifelodun",
              "Ajegunle"
            ],
            "cities": [
              {
                "code": "NG-LA-AJEROMI-IFELODUN-AJEROMI-IFELODUN",
                "name": "Ajeromi-Ifelodun"
              },
              {
                "code": "NG-LA-AJEROMI-IFELODUN-IFELODUN",
                "name": "Ifelodun"
              }
            ]
          },
          {
            "code": "NG-LA-ALIMOSHO",
            "name": "Alimosho",
            "cities": [
              {
                "code": "NG-LA-ALIMOSHO-ALIMOSHO",
                "name": "Alimosho"
              },
              {
                "code": "NG-LA-ALIMOSHO-AGBADO-OKE-ODO",
                "name": "Agbado/Oke-Odo",
                "aliases": [
                  "Agbado",
                  "Oke-Odo",
                  "Oke Odo"
                ]
              },
              {
                "code": "NG-LA-ALIMOSHO-AYOBO-IPAJA",
                "name": "Ayobo/Ipaja",
                "aliases": [
                  "Ayobo",
                  "Ipaja"
                ]
              },
              {
                "code": "NG-LA-ALIMOSHO-EGBE-IDIMU",
                "name": "Egbe/Idimu",
                "aliases": [
                  "Egbe Idimu",
                  "Egbeda-Idimu",
                  "Egbeda Idimu",
                  "Egbeda",
                  "Idimu"
                ]
              },
              {
                "code": "NG-LA-ALIMOSHO-IKOTUN-IGANDO",
                "name": "Ikotun/Igando",
                "aliases": [
                  "Ikotun",
                  "Igando"
                ]
              },
              {
                "code": "NG-LA-ALIMOSHO-MOSAN-OKUNOLA",
                "name": "Mosan/Okunola"
              }
            ]
          },
          {
            "code": "NG-LA-AMUWO-ODOFIN",
            "name": "Amuwo-Odofin",
            "cities": [
              {
                "code": "NG-LA-AMUWO-ODOFIN-AMUWO-ODOFIN",
                "name": "Amuwo-Odofin"
              },
              {
                "code": "NG-LA-AMUWO-ODOFIN-ORIADE",
                "name": "Oriade"
              }
            ]
          },
          {
            "code": "NG-LA-APAPA",
            "name": "Apapa",
            "cities": [
              {
                "code": "NG-LA-APAPA-APAPA",
                "name": "Apapa"
              },
              {
                "code": "NG-LA-APAPA-APAPA-IGANMU",
                "name": "Apapa-Iganmu"
              }
            ]
          },
          {
            "code": "NG-LA-BADAGRY",
            "name": "Badagry",
            "cities": [
              {
                "code": "NG-LA-BADAGRY-BADAGRY",
                "name": "Badagry"
              },
              {
                "code": "NG-LA-BADAGRY-BADAGRY-WEST",
                "name": "Badagry West"
              },
              {
                "code": "NG-LA-BADAGRY-OLORUNDA",
                "name": "Olorunda"
              }
            ]
          },
          {
            "code": "NG-LA-EPE",
            "name": "Epe",
            "cities": [
              {
                "code": "NG-LA-EPE-EPE",
                "name": "Epe"
              },
              {
                "code": "NG-LA-EPE-EREDO",
                "name": "Eredo"
              },
              {
                "code": "NG-LA-EPE-IKOSI-EJIRIN",
                "name": "Ikosi-Ejirin"
              }
            ]
          },
          {
            "code": "NG-LA-ETI-OSA",
            "name": "Eti-Osa",
            "cities": [
              {
                "code": "NG-LA-ETI-OSA-ETI-OSA",
                "name": "Eti-Osa"
              },
              {
                "code": "NG-LA-ETI-OSA-ETI-OSA-EAST",
                "name": "Eti-Osa East"
              },
              {
                "code": "NG-LA-ETI-OSA-IRU-VICTORIA-ISLAND",
                "name": "Iru/Victoria Island",
                "aliases": [
                  "Victoria Island",
                  "VI",
                  "Iru"
                ]
              },
              {
                "code": "NG-LA-ETI-OSA-IKOYI-OBALENDE",
                "name": "Ikoyi/Obalende",
                "aliases": [
                  "Ikoyi",
                  "Obalende"
                ]
              }
            ]
          },
          {
            "code": "NG-LA-IBEJU-LEKKI",
            "name": "Ibeju-Lekki",
            "aliases": [
              "Ibeju Lekki"
            ],
            "cities": [
              {
                "code": "NG-LA-IBEJU-LEKKI-IBEJU-LEKKI",
                "name": "Ibeju-Lekki"
              },
              {
                "code": "NG-LA-IBEJU-LEKKI-LEKKI",
                "name": "Lekki",
                "aliases": [
                  "Lekki Phase 1",
                  "Lekki Phase One"
                ]
              }
            ]
          },
          {
            "code": "NG-LA-IFAKO-IJAIYE",
            "name": "Ifako-Ijaiye",
            "aliases": [
              "Ifako Ijaye",
              "Ifako-Ijaye"
            ],
            "cities": [
              {
                "code": "NG-LA-IFAKO-IJAIYE-IFAKO-IJAIYE",
                "name": "Ifako-Ijaiye"
              },
              {
                "code": "NG-LA-IFAKO-IJAIYE-OJOKORO",
                "name": "Ojokoro"
              }
            ]
          },
          {
            "code": "NG-LA-IKEJA",
            "name": "Ikeja",
            "cities": [
              {
                "code": "NG-LA-IKEJA-IKEJA",
                "name": "Ikeja"
              },
              {
                "code": "NG-LA-IKEJA-OJODU",
                "name": "Ojodu"
              },
              {
                "code": "NG-LA-IKEJA-ONIGBONGBO",
                "name": "Onigbongbo"
              }
            ]
          },
          {
            "code": "NG-LA-IKORODU",
            "name": "Ikorodu",
            "cities": [
              {
                "code": "NG-LA-IKORODU-IKORODU",
                "name": "Ikorodu"
              },
              {
                "code": "NG-LA-IKORODU-IGBOGBO-BAIYEKU",
                "name": "Igbogbo/Baiyeku",
                "aliases": [
                  "Igbogbo",
                  "Baiyeku"
                ]
              },
              {
                "code": "NG-LA-IKORODU-IJEDE",
                "name": "Ijede"
              },
              {
                "code": "NG-LA-IKORODU-IKORODU-NORTH",
                "name": "Ikorodu North"
              },
              {
                "code": "NG-LA-IKORODU-IKORODU-WEST",
                "name": "Ikorodu West"
              },
              {
                "code": "NG-LA-IKORODU-IMOTA",
                "name": "Imota"
              }
            ]
          },
          {
            "code": "NG-LA-KOSOFE",
            "name": "Kosofe",
            "cities": [
              {
                "code": "NG-LA-KOSOFE-KOSOFE",
                "name": "Kosofe"
              },
              {
                "code": "NG-LA-KOSOFE-AGBOYI-KETU",
                "name": "Agboyi/Ketu",
                "aliases": [
                  "Ketu",
                  "Agboyi"
                ]
              },
              {
                "code": "NG-LA-KOSOFE-IKOSI-ISHERI",
                "name": "Ikosi-Isheri"
              }
            ]
          },
          {
            "code": "NG-LA-LAGOS-ISLAND",
            "name": "Lagos Island",
            "aliases": [
              "Lagos Island Central"
            ],
            "cities": [
              {
                "code": "NG-LA-LAGOS-ISLAND-LAGOS-ISLAND",
                "name": "Lagos Island"
              },
              {
                "code": "NG-LA-LAGOS-ISLAND-LAGOS-ISLAND-EAST",
                "name": "Lagos Island East"
              }
            ]
          },
          {
            "code": "NG-LA-LAGOS-MAINLAND",
            "name": "Lagos Mainland",
            "cities": [
              {
                "code": "NG-LA-LAGOS-MAINLAND-LAGOS-MAINLAND",
                "name": "Lagos Mainland"
              },
              {
                "code": "NG-LA-LAGOS-MAINLAND-YABA",
                "name": "Yaba"
              }
            ]
          },
          {
            "code": "NG-LA-MUSHIN",
            "name": "Mushin",
            "cities": [
              {
                "code": "NG-LA-MUSHIN-MUSHIN",
                "name": "Mushin"
              },
              {
                "code": "NG-LA-MUSHIN-ODI-OLOWO-OJUWOYE",
                "name": "Odi-Olowo/Ojuwoye",
                "aliases": [
                  "Odi Olowo",
                  "Ojuwoye"
                ]
              }
            ]
          },
          {
            "code": "NG-LA-OJO",
            "name": "Ojo",
            "cities": [
              {
                "code": "NG-LA-OJO-OJO",
                "name": "Ojo"
              },
              {
                "code": "NG-LA-OJO-IBA",
                "name": "Iba"
              },
              {
                "code": "NG-LA-OJO-OTO-AWORI",
                "name": "Oto-Awori"
              }
            ]
          },
          {
            "code": "NG-LA-OSHODI-ISOLO",
            "name": "Oshodi-Isolo",
            "aliases": [
              "Oshodi",
              "Oshodi Isolo"
            ],
            "cities": [
              {
                "code": "NG-LA-OSHODI-ISOLO-OSHODI-ISOLO",
                "name": "Oshodi-Isolo"
              },
              {
                "code": "NG-LA-OSHODI-ISOLO-EJIGBO",
                "name": "Ejigbo"
              },
              {
                "code": "NG-LA-OSHODI-ISOLO-ISOLO",
                "name": "Isolo"
              }
            ]
          },
          {
            "code": "NG-LA-SHOMOLU",
            "name": "Shomolu",
            "aliases": [
              "Somolu"
            ],
            "cities": [
              {
                "code": "NG-LA-SHOMOLU-SHOMOLU",
                "name": "Shomolu"
              },
              {
                "code": "NG-LA-SHOMOLU-BARIGA",
                "name": "Bariga"
              }
            ]
          },
          {
            "code": "NG-LA-SURULERE",
            "name": "Surulere",
            "cities": [
              {
                "code": "NG-LA-SURULERE-SURULERE",
                "name": "Surulere"
              },
              {
                "code": "NG-LA-SURULERE-COKER-AGUDA",
                "name": "Coker-Aguda"
              },
              {
                "code": "NG-LA-SURULERE-ITIRE-IKATE",
                "name": "Itire-Ikate"
              }
            ]
          }
        ]
      },
      {
        "code": "NG-NA",
        "name": "Nasarawa",
        "aliases": [
          "Nassarawa"
        ],
        "lgas": [
          {
            "code": "NG-NA-AKWANGA",
            "name": "Akwanga"
          },
          {
            "code": "NG-NA-AWE",
            "name": "Awe"
          },
          {
            "code": "NG-NA-DOMA",
            "name": "Doma"
          },
          {
            "code": "NG-NA-KARU",
            "name": "Karu"
          },
          {
            "code": "NG-NA-KEANA",
            "name": "Keana"
          },
          {
            "code": "NG-NA-KEFFI",
            "name": "Keffi"
          },
          {
            "code": "NG-NA-KOKONA",
            "name": "Kokona"
          },
          {
            "code": "NG-NA-LAFIA",
            "name": "Lafia"
          },
          {
            "code": "NG-NA-NASARAWA",
            "name": "Nasarawa"
          },
          {
            "code": "NG-NA-NASARAWA-EGON",
            "name": "Nasarawa Egon"
          },
          {
            "code": "NG-NA-OBI",
            "name": "Obi"
          },
          {
            "code": "NG-NA-TOTO",
            "name": "Toto"
          },
          {
            "code": "NG-NA-WAMBA",
            "name": "Wamba"
          }
        ]
      },
      {
        "code": "NG-NI",
        "name": "Niger",
        "lgas": [
          {
            "code": "NG-NI-AGAIE",
            "name": "Agaie"
          },
          {
            "code": "NG-NI-AGWARA",
            "name": "Agwara"
          },
          {
            "code": "NG-NI-BIDA",
            "name": "Bida"
          },
          {
            "code": "NG-NI-BORGU",
            "name": "Borgu"
          },
          {
            "code": "NG-NI-BOSSO",
            "name": "Bosso"
          },
          {
            "code": "NG-NI-CHANCHAGA",
            "name": "Chanchaga"
          },
          {
            "code": "NG-NI-EDATI",
            "name": "Edati"
          },
          {
            "code": "NG-NI-GBAKO",
            "name": "Gbako"
          },
          {
            "code": "NG-NI-GURARA",
            "name": "Gurara"
          },
          {
            "code": "NG-NI-KATCHA",
            "name": "Katcha"
          },
          {
            "code": "NG-NI-KONTAGORA",
            "name": "Kontagora"
          },
          {
            "code": "NG-NI-LAPAI",
            "name": "Lapai"
          },
          {
            "code": "NG-NI-LAVUN",
            "name": "Lavun"
          },
          {
            "code": "NG-NI-MAGAMA",
            "name": "Magama"
          },
          {
            "code": "NG-NI-MARIGA",
            "name": "Mariga"
          },
          {
            "code": "NG-NI-MASHEGU",
            "name": "Mashegu"
          },
          {
            "code": "NG-NI-MOKWA",
            "name": "Mokwa"
          },
          {
            "code": "NG-NI-MOYA",
            "name": "Moya"
          },
          {
            "code": "NG-NI-PAIKORO",
            "name": "Paikoro"
          },
          {
            "code": "NG-NI-RAFI",
            "name": "Rafi"
          },
          {
            "code": "NG-NI-RIJAU",
            "name": "Rijau"
          },
          {
            "code": "NG-NI-SHIRORO",
            "name": "Shiroro"
          },
          {
            "code": "NG-NI-SULEJA",
            "name": "Suleja"
          },
          {
            "code": "NG-NI-TAFA",
            "name": "Tafa"
          },
          {
            "code": "NG-NI-WUSHISHI",
            "name": "Wushishi"
          }
        ]
      },
      {
        "code": "NG-OG",
        "name": "Ogun",
        "lgas": [
          {
            "code": "NG-OG-ABEOKUTA-NORTH",
            "name": "Abeokuta North"
          },
          {
            "code": "NG-OG-ABEOKUTA-SOUTH",
            "name": "Abeokuta South"
          },
          {
            "code": "NG-OG-ADO-ODO-OTA",
            "name": "Ado-Odo/Ota"
          },
          {
            "code": "NG-OG-EWEKORO",
            "name": "Ewekoro"
          },
          {
            "code": "NG-OG-IFO",
            "name": "Ifo"
          },
          {
            "code": "NG-OG-IJEBU-EAST",
            "name": "Ijebu East"
          },
          {
            "code": "NG-OG-IJEBU-NORTH",
            "name": "Ijebu North"
          },
          {
            "code": "NG-OG-IJEBU-NORTH-EAST",
            "name": "Ijebu North East"
          },
          {
            "code": "NG-OG-IJEBU-ODE",
            "name": "Ijebu Ode"
          },
          {
            "code": "NG-OG-IKENNE",
            "name": "Ikenne"
          },
          {
            "code": "NG-OG-IMEKO-AFON",
            "name": "Imeko Afon"
          },
          {
            "code": "NG-OG-IPOKIA",
            "name": "Ipokia"
          },
          {
            "code": "NG-OG-OBAFEMI-OBAFEMI-OWODE",
            "name": "Obafemi/Obafemi Owode"
          },
          {
            "code": "NG-OG-ODEDA",
            "name": "Odeda"
          },
          {
            "code": "NG-OG-ODOGBOLU",
            "name": "Odogbolu"
          },
          {
            "code": "NG-OG-OGUN-WATERSIDE",
            "name": "Ogun Waterside"
          },
          {
            "code": "NG-OG-REMO-NORTH",
            "name": "Remo North"
          },
          {
            "code": "NG-OG-SHAGA-SHAGAMU",
            "name": "Shaga/Shagamu"
          },
          {
            "code": "NG-OG-YEWA-NORTH",
            "name": "Yewa North"
          },
          {
            "code": "NG-OG-YEWA-SOUTH",
            "name": "Yewa South"
          }
        ]
      },
      {
        "code": "NG-ON",
        "name": "Ondo",
        "lgas": [
          {
            "code": "NG-ON-AKOKO-NORTH-EAST",
            "name": "Akoko North-East"
          },
          {
            "code": "NG-ON-AKOKO-NORTH-WEST",
            "name": "Akoko North-West"
          },
          {
            "code": "NG-ON-AKOKO-SOUTH-EAST",
            "name": "Akoko South-East"
          },
          {
            "code": "NG-ON-AKOKO-SOUTH-WEST",
            "name": "Akoko South-West"
          },
          {
            "code": "NG-ON-AKURE-NORTH",
            "name": "Akure North"
          },
          {
            "code": "NG-ON-AKURE-SOUTH",
            "name": "Akure South"
          },
          {
            "code": "NG-ON-ESE-ODO",
            "name": "Ese Odo"
          },
          {
            "code": "NG-ON-IDANRE",
            "name": "Idanre"
          },
          {
            "code": "NG-ON-IFEDORE",
            "name": "Ifedore"
          },
          {
            "code": "NG-ON-ILAJE",
            "name": "Ilaje"
          },
          {
            "code": "NG-ON-ILE-OLUJI-OKEIGBO",
            "name": "Ile Oluji/Okeigbo"
          },
          {
            "code": "NG-ON-IRELE",
            "name": "Irele"
          },
          {
            "code": "NG-ON-ODIGBO",
            "name": "Odigbo"
          },
          {
            "code": "NG-ON-OKITIPUPA",
            "name": "Okitipupa"
          },
          {
            "code": "NG-ON-ONDO-EAST",
            "name": "Ondo East"
          },
          {
            "code": "NG-ON-ONDO-WEST",
            "name": "Ondo West"
          },
          {
            "code": "NG-ON-OSE",
            "name": "Ose"
          },
          {
            "code": "NG-ON-OWO",
            "name": "Owo"
          }
        ]
      },
      {
        "code": "NG-OS",
        "name": "Osun",
        "lgas": [
          {
            "code": "NG-OS-AIYEDAADE",
            "name": "Aiyedaade"
          },
          {
            "code": "NG-OS-AIYEDIRE",
            "name": "Aiyedire"
          },
          {
            "code": "NG-OS-ATAKUNMOSA-EAST",
            "name": "Atakunmosa East"
          },
          {
            "code": "NG-OS-ATAKUNMOSA-WEST",
            "name": "Atakunmosa West"
          },
          {
            "code": "NG-OS-BOLUWADURO",
            "name": "Boluwaduro"
          },
          {
            "code": "NG-OS-BORIPE",
            "name": "Boripe"
          },
          {
            "code": "NG-OS-EDE-NORTH",
            "name": "Ede North"
          },
          {
            "code": "NG-OS-EDE-SOUTH",
            "name": "Ede South"
          },
          {
            "code": "NG-OS-EGBEDORE",
            "name": "Egbedore"
          },
          {
            "code": "NG-OS-EJIGBO",
            "name": "Ejigbo"
          },
          {
            "code": "NG-OS-IFE-CENTRAL",
            "name": "Ife Central"
          },
          {
            "code": "NG-OS-IFE-EAST",
            "name": "Ife East"
          },
          {
            "code": "NG-OS-IFE-NORTH",
            "name": "Ife North"
          },
          {
            "code": "NG-OS-IFE-SOUTH",
            "name": "Ife South"
          },
          {
            "code": "NG-OS-IFEDAYO",
            "name": "Ifedayo"
          },
          {
            "code": "NG-OS-IFELODUN",
            "name": "Ifelodun"
          },
          {
            "code": "NG-OS-ILA",
            "name": "Ila"
          },
          {
            "code": "NG-OS-ILESA-EAST",
            "name": "Ilesa East"
          },
          {
            "code": "NG-OS-ILESA-WEST",
            "name": "Ilesa West"
          },
          {
            "code": "NG-OS-IREPODUN",
            "name": "Irepodun"
          },
          {
            "code": "NG-OS-IREWOLE",
            "name": "Irewole"
          },
          {
            "code": "NG-OS-ISOKAN",
            "name": "Isokan"
          },
          {
            "code": "NG-OS-IWO",
            "name": "Iwo"
          },
          {
            "code": "NG-OS-OBOKUN",
            "name": "Obokun"
          },
          {
            "code": "NG-OS-ODO-OTIN",
            "name": "Odo Otin"
          },
          {
            "code": "NG-OS-OLA-OLUWA",
            "name": "Ola Oluwa"
          },
          {
            "code": "NG-OS-OLORUNDA",
            "name": "Olorunda"
          },
          {
            "code": "NG-OS-ORIADE",
            "name": "Oriade"
          },
          {
            "code": "NG-OS-OROLU",
            "name": "Orolu"
          },
          {
            "code": "NG-OS-OSOGBO",
            "name": "Osogbo"
          }
        ]
      },
      {
        "code": "NG-OY",
        "name": "Oyo",
        "lgas": [
          {
            "code": "NG-OY-AFIJIO",
            "name": "Afijio"
          },
          {
            "code": "NG-OY-AKINYELE",
            "name": "Akinyele"
          },
          {
            "code": "NG-OY-ATIBA",
            "name": "Atiba"
          },
          {
            "code": "NG-OY-ATISBO",
            "name": "Atisbo"
          },
          {
            "code": "NG-OY-EGBEDA",
            "name": "Egbeda"
          },
          {
            "code": "NG-OY-IBADAN-NORTH",
            "name": "Ibadan North"
          },
          {
            "code": "NG-OY-IBADAN-NORTH-EAST",
            "name": "Ibadan North-East"
          },
          {
            "code": "NG-OY-IBADAN-NORTH-WEST",
            "name": "Ibadan North-West"
          },
          {
            "code": "NG-OY-IBADAN-SOUTH-EAST",
            "name": "Ibadan South-East"
          },
          {
            "code": "NG-OY-IBADAN-SOUTH-WEST",
            "name": "Ibadan South-West"
          },
          {
            "code": "NG-OY-IBARAPA-CENTRAL",
            "name": "Ibarapa Central"
          },
          {
            "code": "NG-OY-IBARAPA-EAST",
            "name": "Ibarapa East"
          },
          {
            "code": "NG-OY-IBARAPA-NORTH",
            "name": "Ibarapa North"
          },
          {
            "code": "NG-OY-IDO",
            "name": "Ido"
          },
          {
            "code": "NG-OY-IREPO",
            "name": "Irepo"
          },
          {
            "code": "NG-OY-ISEYIN",
            "name": "Iseyin"
          },
          {
            "code": "NG-OY-ITESIWAJU",
            "name": "Itesiwaju"
          },
          {
            "code": "NG-OY-IWAJOWA",
            "name": "Iwajowa"
          },
          {
            "code": "NG-OY-KAJOLA",
            "name": "Kajola"
          },
          {
            "code": "NG-OY-LAGELU",
            "name": "Lagelu"
          },
          {
            "code": "NG-OY-OGBOMOSHO-NORTH",
            "name": "Ogbomosho North"
          },
          {
            "code": "NG-OY-OGBOMOSHO-SOUTH",
            "name": "Ogbomosho South"
          },
          {
            "code": "NG-OY-OGO-OLUWA",
            "name": "Ogo Oluwa"
          },
          {
            "code": "NG-OY-OLORUNSOGO",
            "name": "Olorunsogo"
          },
          {
            "code": "NG-OY-OLUYOLE",
            "name": "Oluyole"
          },
          {
            "code": "NG-OY-ONA-ARA",
            "name": "Ona Ara"
          },
          {
            "code": "NG-OY-ORELOPE",
            "name": "Orelope"
          },
          {
            "code": "NG-OY-ORI-IRE",
            "name": "Ori Ire"
          },
          {
            "code": "NG-OY-OYO-EAST",
            "name": "Oyo East"
          },
          {
            "code": "NG-OY-OYO-WEST",
            "name": "Oyo West"
          },
          {
            "code": "NG-OY-SAKI-EAST",
            "name": "Saki East"
          },
          {
            "code": "NG-OY-SAKI-WEST",
            "name": "Saki West"
          },
          {
            "code": "NG-OY-SURULERE",
            "name": "Surulere"
          }
        ]
      },
      {
        "code": "NG-PL",
        "name": "Plateau",
        "lgas": [
          {
            "code": "NG-PL-BARKIN-LADI",
            "name": "Barkin Ladi"
          },
          {
            "code": "NG-PL-BASSA",
            "name": "Bassa"
          },
          {
            "code": "NG-PL-BOKKOS",
            "name": "Bokkos"
          },
          {
            "code": "NG-PL-JOS-EAST",
            "name": "Jos East"
          },
          {
            "code": "NG-PL-JOS-NORTH",
            "name": "Jos North"
          },
          {
            "code": "NG-PL-JOS-SOUTH",
            "name": "Jos South"
          },
          {
            "code": "NG-PL-KANAM",
            "name": "Kanam"
          },
          {
            "code": "NG-PL-KANKE",
            "name": "Kanke"
          },
          {
            "code": "NG-PL-LANGTANG-NORTH",
            "name": "Langtang North"
          },
          {
            "code": "NG-PL-LANGTANG-SOUTH",
            "name": "Langtang South"
          },
          {
            "code": "NG-PL-MANGU",
            "name": "Mangu"
          },
          {
            "code": "NG-PL-MIKANG",
            "name": "Mikang"
          },
          {
            "code": "NG-PL-PANKSHIN",
            "name": "Pankshin"
          },
          {
            "code": "NG-PL-QUA-AN-PAN",
            "name": "Qua'an Pan"
          },
          {
            "code": "NG-PL-RIYOM",
            "name": "Riyom"
          },
          {
            "code": "NG-PL-SHENDAM",
            "name": "Shendam"
          },
          {
            "code": "NG-PL-WASE",
            "name": "Wase"
          }
        ]
      },
      {
        "code": "NG-RI",
        "name": "Rivers",
        "lgas": [
          {
            "code": "NG-RI-ABUA-ODUAL",
            "name": "Abua/Odual"
          },
          {
            "code": "NG-RI-AHOADA-EAST",
            "name": "Ahoada East"
          },
          {
            "code": "NG-RI-AHOADA-WEST",
            "name": "Ahoada West"
          },
          {
            "code": "NG-RI-AKUKU-TORU",
            "name": "Akuku-Toru"
          },
          {
            "code": "NG-RI-ANDONI",
            "name": "Andoni"
          },
          {
            "code": "NG-RI-ASARI-TORU",
            "name": "Asari-Toru"
          },
          {
            "code": "NG-RI-BONNY",
            "name": "Bonny"
          },
          {
            "code": "NG-RI-DEGEMA",
            "name": "Degema"
          },
          {
            "code": "NG-RI-ELEME",
            "name": "Eleme"
          },
          {
            "code": "NG-RI-EMUOHA",
            "name": "Emuoha"
          },
          {
            "code": "NG-RI-ETCHE",
            "name": "Etche"
          },
          {
            "code": "NG-RI-GOKANA",
            "name": "Gokana"
          },
          {
            "code": "NG-RI-IKWERRE",
            "name": "Ikwerre"
          },
          {
            "code": "NG-RI-KHANA",
            "name": "Khana"
          },
          {
            "code": "NG-RI-OBIO-AKPOR",
            "name": "Obio/Akpor"
          },
          {
            "code": "NG-RI-OGBA-EGBEMA-NDONI",
            "name": "Ogba/Egbema/Ndoni"
          },
          {
            "code": "NG-RI-OGU-BOLO",
            "name": "Ogu/Bolo"
          },
          {
            "code": "NG-RI-OKRIKA",
            "name": "Okrika"
          },
          {
            "code": "NG-RI-OMUMA",
            "name": "Omuma"
          },
          {
            "code": "NG-RI-OPOBO-NKORO",
            "name": "Opobo/Nkoro"
          },
          {
            "code": "NG-RI-OYIGBO",
            "name": "Oyigbo"
          },
          {
            "code": "NG-RI-PORT-HARCOURT",
            "name": "Port Harcourt"
          },
          {
            "code": "NG-RI-TAI",
            "name": "Tai"
          }
        ]
      },
      {
        "code": "NG-SO",
        "name": "Sokoto",
        "lgas": [
          {
            "code": "NG-SO-BINJI",
            "name": "Binji"
          },
          {
            "code": "NG-SO-BODINGA",
            "name": "Bodinga"
          },
          {
            "code": "NG-SO-DANGE-SHUNI",
            "name": "Dange Shuni"
          },
          {
            "code": "NG-SO-GADA",
            "name": "Gada"
          },
          {
            "code": "NG-SO-GORON-GORONYO",
            "name": "Goron/Goronyo"
          },
          {
            "code": "NG-SO-GUDU",
            "name": "Gudu"
          },
          {
            "code": "NG-SO-GWADABAWA",
            "name": "Gwadabawa"
          },
          {
            "code": "NG-SO-ILLELA",
            "name": "Illela"
          },
          {
            "code": "NG-SO-ISA",
            "name": "Isa"
          },
          {
            "code": "NG-SO-KEBBE",
            "name": "Kebbe"
          },
          {
            "code": "NG-SO-KWARE",
            "name": "Kware"
          },
          {
            "code": "NG-SO-RABAH",
            "name": "Rabah"
          },
          {
            "code": "NG-SO-SABON-BIRNI",
            "name": "Sabon Birni"
          },
          {
            "code": "NG-SO-SHAGARI",
            "name": "Shagari"
          },
          {
            "code": "NG-SO-SILAME",
            "name": "Silame"
          },
          {
            "code": "NG-SO-SOKOTO-NORTH",
            "name": "Sokoto North"
          },
          {
            "code": "NG-SO-SOKOTO-SOUTH",
            "name": "Sokoto South"
          },
          {
            "code": "NG-SO-TAMBUWAL",
            "name": "Tambuwal"
          },
          {
            "code": "NG-SO-TANGAZA",
            "name": "Tangaza"
          },
          {
            "code": "NG-SO-TURETA",
            "name": "Tureta"
          },
          {
            "code": "NG-SO-WAMAKO",
            "name": "Wamako"
          },
          {
            "code": "NG-SO-WURNO",
            "name": "Wurno"
          },
          {
            "code": "NG-SO-YABO",
            "name": "Yabo"
          }
        ]
      },
      {
        "code": "NG-TA",
        "name": "Taraba",
        "lgas": [
          {
            "code": "NG-TA-ARDO-KOLA",
            "name": "Ardo Kola"
          },
          {
            "code": "NG-TA-BALI",
            "name": "Bali"
          },
          {
            "code": "NG-TA-DONGA",
            "name": "Donga"
          },
          {
            "code": "NG-TA-GASHAKA",
            "name": "Gashaka"
          },
          {
            "code": "NG-TA-GASSOL",
            "name": "Gassol"
          },
          {
            "code": "NG-TA-IBI",
            "name": "Ibi"
          },
          {
            "code": "NG-TA-JALINGO",
            "name": "Jalingo"
          },
          {
            "code": "NG-TA-KARIM-LAMIDO",
            "name": "Karim Lamido"
          },
          {
            "code": "NG-TA-KUMI",
            "name": "Kumi"
          },
          {
            "code": "NG-TA-LAU",
            "name": "Lau"
          },
          {
            "code": "NG-TA-SARDAUNA",
            "name": "Sardauna"
          },
          {
            "code": "NG-TA-TAKUM",
            "name": "Takum"
          },
          {
            "code": "NG-TA-USSA",
            "name": "Ussa"
          },
          {
            "code": "NG-TA-WUKARI",
            "name": "Wukari"
          },
          {
            "code": "NG-TA-YORRO",
            "name": "Yorro"
          },
          {
            "code": "NG-TA-ZING",
            "name": "Zing"
          }
        ]
      },
      {
        "code": "NG-YO",
        "name": "Yobe",
        "lgas": [
          {
            "code": "NG-YO-BADE",
            "name": "Bade"
          },
          {
            "code": "NG-YO-BURSARI",
            "name": "Bursari"
          },
          {
            "code": "NG-YO-DAMATURU",
            "name": "Damaturu"
          },
          {
            "code": "NG-YO-FIKA",
            "name": "Fika"
          },
          {
            "code": "NG-YO-FUNE",
            "name": "Fune"
          },
          {
            "code": "NG-YO-GEIDAM",
            "name": "Geidam"
          },
          {
            "code": "NG-YO-GUJBA",
            "name": "Gujba"
          },
          {
            "code": "NG-YO-GULANI",
            "name": "Gulani"
          },
          {
            "code": "NG-YO-JAKUSKO",
            "name": "Jakusko"
          },
          {
            "code": "NG-YO-KARASUWA",
            "name": "Karasuwa"
          },
          {
            "code": "NG-YO-MACHINA",
            "name": "Machina"
          },
          {
            "code": "NG-YO-NANGERE",
            "name": "Nangere"
          },
          {
            "code": "NG-YO-NGURU",
            "name": "Nguru"
          },
          {
            "code": "NG-YO-POTISKUM",
            "name": "Potiskum"
          },
          {
            "code": "NG-YO-TARMUWA",
            "name": "Tarmuwa"
          },
          {
            "code": "NG-YO-YUNUSARI",
            "name": "Yunusari"
          },
          {
            "code": "NG-YO-YUSUFARI",
            "name": "Yusufari"
          }
        ]
      },
      {
        "code": "NG-ZA",
        "name": "Zamfara",
        "lgas": [
          {
            "code": "NG-ZA-ANKA",
            "name": "Anka"
          },
          {
            "code": "NG-ZA-BAKURA",
            "name": "Bakura"
          },
          {
            "code": "NG-ZA-BIRNIN-MAGAJI-KIYAW",
            "name": "Birnin Magaji/Kiyaw"
          },
          {
            "code": "NG-ZA-BUKKUYUM",
            "name": "Bukkuyum"
          },
          {
            "code": "NG-ZA-BUNGUDU",
            "name": "Bungudu"
          },
          {
            "code": "NG-ZA-CHAFE",
            "name": "Chafe"
          },
          {
            "code": "NG-ZA-GUMMI",
            "name": "Gummi"
          },
          {
            "code": "NG-ZA-GUSAU",
            "name": "Gusau"
          },
          {
            "code": "NG-ZA-KAURA-NAMODA",
            "name": "Kaura Namoda"
          },
          {
            "code": "NG-ZA-MARADUN",
            "name": "Maradun"
          },
          {
            "code": "NG-ZA-MARU",
            "name": "Maru"
          },
          {
            "code": "NG-ZA-SHINKAFI",
            "name": "Shinkafi"
          },
          {
            "code": "NG-ZA-TALATA-MAFARA",
            "name": "Talata Mafara"
          },
          {
            "code": "NG-ZA-ZURMI",
            "name": "Zurmi"
          }
        ]
      }
    ]
  },
  {
    "code": "GH",
    "name": "Ghana",
    "labels": {
      "state": "Region",
      "lga": "District",
      "city": "City / Town"
    },
    "states": [
      {
        "code": "GH-AF",
        "name": "Ahafo"
      },
      {
        "code": "GH-AH",
        "name": "Ashanti"
      },
      {
        "code": "GH-BO",
        "name": "Bono"
      },
      {
        "code": "GH-BE",
        "name": "Bono East"
      },
      {
        "code": "GH-CP",
        "name": "Central"
      },
      {
        "code": "GH-EP",
        "name": "Eastern"
      },
      {
        "code": "GH-AA",
        "name": "Greater Accra"
      },
      {
        "code": "GH-NE",
        "name": "North East"
      },
      {
        "code": "GH-NP",
        "name": "Northern"
      },
      {
        "code": "GH-OT",
        "name": "Oti"
      },
      {
        "code": "GH-SV",
        "name": "Savannah"
      },
      {
        "code": "GH-UE",
        "name": "Upper East"
      },
      {
        "code": "GH-UW",
        "name": "Upper West"
      },
      {
        "code": "GH-TV",
        "name": "Volta"
      },
      {
        "code": "GH-WP",
        "name": "Western"
      },
      {
        "code": "GH-WN",
        "name": "Western North"
      }
    ]
  },
  {
    "code": "KE",
    "name": "Kenya",
    "labels": {
      "state": "County",
      "lga": "Sub-county",
      "city": "Town"
    },
    "states": [
      {
        "code": "KE-01",
        "name": "Baringo"
      },
      {
        "code": "KE-02",
        "name": "Bomet"
      },
      {
        "code": "KE-03",
        "name": "Bungoma"
      },
      {
        "code": "KE-04",
        "name": "Busia"
      },
      {
        "code": "KE-05",
        "name": "Elgeyo-Marakwet"
      },
      {
        "code": "KE-06",
        "name": "Embu"
      },
      {
        "code": "KE-07",
        "name": "Garissa"
      },
      {
        "code": "KE-08",
        "name": "Homa Bay"
      },
      {
        "code": "KE-09",
        "name": "Isiolo"
      },
      {
        "code": "KE-10",
        "name": "Kajiado"
      },
      {
        "code": "KE-11",
        "name": "Kakamega"
      },
      {
        "code": "KE-12",
        "name": "Kericho"
      },
      {
        "code": "KE-13",
        "name": "Kiambu"
      },
      {
        "code": "KE-14",
        "name": "Kilifi"
      },
      {
        "code": "KE-15",
        "name": "Kirinyaga"
      },
      {
        "code": "KE-16",
        "name": "Kisii"
      },
      {
        "code": "KE-17",
        "name": "Kisumu"
      },
      {
        "code": "KE-18",
        "name": "Kitui"
      },
      {
        "code": "KE-19",
        "name": "Kwale"
      },
      {
        "code": "KE-20",
        "name": "Laikipia"
      },
      {
        "code": "KE-21",
        "name": "Lamu"
      },
      {
        "code": "KE-22",
        "name": "Machakos"
      },
      {
        "code": "KE-23",
        "name": "Makueni"
      },
      {
        "code": "KE-24",
        "name": "Mandera"
      },
      {
        "code": "KE-25",
        "name": "Marsabit"
      },
      {
        "code": "KE-26",
        "name": "Meru"
      },
      {
        "code": "KE-27",
        "name": "Migori"
      },
      {
        "code": "KE-28",
        "name": "Mombasa"
      },
      {
        "code": "KE-29",
        "name": "Murang'a"
      },
      {
        "code": "KE-30",
        "name": "Nairobi City"
      },
      {
        "code": "KE-31",
        "name": "Nakuru"
      },
      {
        "code": "KE-32",
        "name": "Nandi"
      },
      {
        "code": "KE-33",
        "name": "Narok"
      },
      {
        "code": "KE-34",
        "name": "Nyamira"
      },
      {
        "code": "KE-35",
        "name": "Nyandarua"
      },
      {
        "code": "KE-36",
        "name": "Nyeri"
      },
      {
        "code": "KE-37",
        "name": "Samburu"
      },
      {
        "code": "KE-38",
        "name": "Siaya"
      },
      {
        "code": "KE-39",
        "name": "Taita-Taveta"
      },
      {
        "code": "KE-40",
        "name": "Tana River"
      },
      {
        "code": "KE-41",
        "name": "Tharaka-Nithi"
      },
      {
        "code": "KE-42",
        "name": "Trans Nzoia"
      },
      {
        "code": "KE-43",
        "name": "Turkana"
      },
      {
        "code": "KE-44",
        "name": "Uasin Gishu"
      },
      {
        "code": "KE-45",
        "name": "Vihiga"
      },
      {
        "code": "KE-46",
        "name": "Wajir"
      },
      {
        "code": "KE-47",
        "name": "West Pokot"
      }
    ]
  },
  {
    "code": "EG",
    "name": "Egypt",
    "labels": {
      "state": "Governorate",
      "lga": "City / Markaz",
      "city": "District / Area"
    },
    "states": [
      {
        "code": "EG-ALX",
        "name": "Alexandria"
      },
      {
        "code": "EG-ASN",
        "name": "Aswan"
      },
      {
        "code": "EG-AST",
        "name": "Asyut"
      },
      {
        "code": "EG-BH",
        "name": "Beheira"
      },
      {
        "code": "EG-BNS",
        "name": "Beni Suef"
      },
      {
        "code": "EG-C",
        "name": "Cairo"
      },
      {
        "code": "EG-DK",
        "name": "Dakahlia"
      },
      {
        "code": "EG-DT",
        "name": "Damietta"
      },
      {
        "code": "EG-FYM",
        "name": "Faiyum"
      },
      {
        "code": "EG-GH",
        "name": "Gharbia"
      },
      {
        "code": "EG-GZ",
        "name": "Giza"
      },
      {
        "code": "EG-IS",
        "name": "Ismailia"
      },
      {
        "code": "EG-KFS",
        "name": "Kafr el-Sheikh"
      },
      {
        "code": "EG-LX",
        "name": "Luxor"
      },
      {
        "code": "EG-MT",
        "name": "Matrouh"
      },
      {
        "code": "EG-MN",
        "name": "Minya"
      },
      {
        "code": "EG-MNF",
        "name": "Monufia"
      },
      {
        "code": "EG-WAD",
        "name": "New Valley"
      },
      {
        "code": "EG-SIN",
        "name": "North Sinai"
      },
      {
        "code": "EG-PTS",
        "name": "Port Said"
      },
      {
        "code": "EG-KB",
        "name": "Qalyubia"
      },
      {
        "code": "EG-KN",
        "name": "Qena"
      },
      {
        "code": "EG-BA",
        "name": "Red Sea"
      },
      {
        "code": "EG-SHR",
        "name": "Sharqia"
      },
      {
        "code": "EG-SHG",
        "name": "Sohag"
      },
      {
        "code": "EG-JS",
        "name": "South Sinai"
      },
      {
        "code": "EG-SUZ",
        "name": "Suez"
      }
    ]
  }
];
