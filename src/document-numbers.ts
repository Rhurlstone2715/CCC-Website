// Historical website document keys are stored outside the new live sequence.
// Their original (or owner-supplied QuickBooks) number remains the display value.
export const documentNumber=(document:{number:number;legacyNumber?:number|null})=>document.legacyNumber??document.number;
