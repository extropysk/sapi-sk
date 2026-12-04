import type { ParticipantId } from '../types.js'

/** Common Peppol identifiers for Slovak e-invoicing (Peppol BIS Billing 3.0). */
export const PEPPOL = {
  documentType: {
    invoice:
      'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2::Invoice##urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0::2.1',
    creditNote:
      'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2::CreditNote##urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0::2.1',
  },
  process: {
    billing: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
  },
  scheme: {
    /** Slovak DIČ, production network. */
    skDic: '0245',
    /** Used by some access points (e.g. eFaktura) for sandbox participants. */
    test: '9915',
  },
} as const

export interface ParsedParticipantId {
  scheme: string
  value: string
}

export function formatParticipantId(scheme: string, value: string): ParticipantId {
  return `${scheme}:${value}`
}

/** Peppol identifier scheme prefix some access points put in front of participant ids. */
const ISO6523_PREFIX = /^iso6523-actorid-upis::/i

/**
 * Bring a participant id to the SAPI-SK form `<scheme>:<value>`: trims
 * whitespace and drops the `iso6523-actorid-upis::` prefix (e.g. eFaktura
 * returns `iso6523-actorid-upis::9915:2121818105` as the sender).
 */
export function normalizeParticipantId(id: ParticipantId): ParticipantId {
  return id.trim().replace(ISO6523_PREFIX, '')
}

export function parseParticipantId(id: ParticipantId): ParsedParticipantId {
  id = normalizeParticipantId(id)
  const i = id.indexOf(':')
  if (i <= 0 || i === id.length - 1) {
    throw new TypeError(`Invalid Peppol participant id "${id}", expected "<scheme>:<value>"`)
  }
  return { scheme: id.slice(0, i), value: id.slice(i + 1) }
}

/**
 * Pick the BIS 3.0 document type id from the UBL root element.
 * Returns `undefined` if the root is neither `Invoice` nor `CreditNote`.
 */
export function inferDocumentTypeId(xml: string): string | undefined {
  const root = /<(?:[\w.-]+:)?(Invoice|CreditNote)[\s/>]/.exec(
    xml.replace(/<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, ''),
  )
  if (!root) return undefined
  return root[1] === 'CreditNote' ? PEPPOL.documentType.creditNote : PEPPOL.documentType.invoice
}
