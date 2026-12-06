import XMLBuilder from 'fast-xml-builder'
import { parseParticipantId } from '../../src'

export interface InvoiceFixtureInput {
  invoiceId: string
  sender: string
  receiver: string
  issueDate?: Date
}

/**
 * UBL as a plain object: keys are element names (in document order),
 * `@_name` are attributes, `#text` is the element text. Amounts are strings so
 * that `10.00` keeps its decimals.
 */
const builder = new XMLBuilder({ ignoreAttributes: false, format: true })

export function toXml(document: Record<string, unknown>): string {
  return builder.build({ '?xml': { '@_version': '1.0', '@_encoding': 'UTF-8' }, ...document })
}

const UBL_NS = {
  '@_xmlns': 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  '@_xmlns:cac': 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  '@_xmlns:cbc': 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
}

const day = (d: Date) => d.toISOString().slice(0, 10)
const eur = (amount: string) => ({ '#text': amount, '@_currencyID': 'EUR' })
const vat = { 'cac:TaxScheme': { 'cbc:ID': 'VAT' } }
const standardRate = { 'cbc:ID': 'S', 'cbc:Percent': '23', ...vat }

function party(participantId: string, address: Record<string, string>, name: string) {
  const { scheme, value } = parseParticipantId(participantId)
  return {
    'cbc:EndpointID': { '#text': value, '@_schemeID': scheme },
    'cac:PostalAddress': { ...address, 'cac:Country': { 'cbc:IdentificationCode': 'SK' } },
    'cac:PartyLegalEntity': { 'cbc:RegistrationName': name },
  }
}

/**
 * Minimal Peppol BIS Billing 3.0 invoice (one line, 23 % VAT).
 * EndpointIDs take the scheme from the participant ids, so the same template
 * works on the sandbox (9915) and in production (0245).
 * Providers validate party data; adjust names and tax ids to your test org.
 */
export function bisInvoice({
  invoiceId,
  sender,
  receiver,
  issueDate = new Date(),
}: InvoiceFixtureInput): string {
  const due = new Date(issueDate.getTime() + 14 * 86_400_000)
  const supplier = party(
    sender,
    { 'cbc:StreetName': 'Testovacia 1', 'cbc:CityName': 'Bratislava', 'cbc:PostalZone': '81101' },
    'SAPI Client Test Sender',
  )
  const customer = party(
    receiver,
    { 'cbc:StreetName': 'Prijímacia 2', 'cbc:CityName': 'Košice', 'cbc:PostalZone': '04001' },
    'SAPI Client Test Receiver',
  )

  return toXml({
    Invoice: {
      ...UBL_NS,
      'cbc:CustomizationID':
        'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
      'cbc:ProfileID': 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
      'cbc:ID': invoiceId,
      'cbc:IssueDate': day(issueDate),
      'cbc:DueDate': day(due),
      'cbc:InvoiceTypeCode': '380',
      'cbc:DocumentCurrencyCode': 'EUR',
      'cbc:BuyerReference': invoiceId,
      'cac:AccountingSupplierParty': {
        'cac:Party': {
          'cbc:EndpointID': supplier['cbc:EndpointID'],
          'cac:PostalAddress': supplier['cac:PostalAddress'],
          // BIS order: PartyTaxScheme comes before PartyLegalEntity.
          'cac:PartyTaxScheme': {
            'cbc:CompanyID': `SK${parseParticipantId(sender).value}`,
            ...vat,
          },
          'cac:PartyLegalEntity': supplier['cac:PartyLegalEntity'],
        },
      },
      'cac:AccountingCustomerParty': { 'cac:Party': customer },
      'cac:PaymentMeans': {
        'cbc:PaymentMeansCode': '30',
        'cac:PayeeFinancialAccount': { 'cbc:ID': 'SK3112000000198742637541' },
      },
      'cac:TaxTotal': {
        'cbc:TaxAmount': eur('2.30'),
        'cac:TaxSubtotal': {
          'cbc:TaxableAmount': eur('10.00'),
          'cbc:TaxAmount': eur('2.30'),
          'cac:TaxCategory': standardRate,
        },
      },
      'cac:LegalMonetaryTotal': {
        'cbc:LineExtensionAmount': eur('10.00'),
        'cbc:TaxExclusiveAmount': eur('10.00'),
        'cbc:TaxInclusiveAmount': eur('12.30'),
        'cbc:PayableAmount': eur('12.30'),
      },
      'cac:InvoiceLine': {
        'cbc:ID': '1',
        'cbc:InvoicedQuantity': { '#text': '1', '@_unitCode': 'C62' },
        'cbc:LineExtensionAmount': eur('10.00'),
        'cac:Item': {
          'cbc:Name': 'SAPI client integration test',
          'cac:ClassifiedTaxCategory': standardRate,
        },
        'cac:Price': { 'cbc:PriceAmount': eur('10.00') },
      },
    },
  })
}
