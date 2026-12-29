// Va pegado a la hoja de Google de las confirmaciones, no a este repo:
// en la hoja, Extensiones > Apps Script, pegar esto, y luego
// Implementar > Nueva implementación > Aplicación web
//   Ejecutar como: Yo    Quién tiene acceso: Cualquier persona
// La URL que termina en /exec es el secreto BODA_HOJA_URL del Worker.

function doPost(e) {
  var candado = LockService.getScriptLock();
  try {
    candado.waitLock(15000); // dos confirmaciones a la vez no se pisan
    var d = JSON.parse(e.postData.contents);
    var libro = SpreadsheetApp.getActiveSpreadsheet();
    var hoja = libro.getSheetByName('Confirmaciones') || libro.insertSheet('Confirmaciones');
    if (hoja.getLastRow() === 0) {
      hoja.appendRow(['Fecha', 'Nombre', 'Asiste', 'Personas']);
      hoja.getRange('A1:D1').setFontWeight('bold');
      hoja.setFrozenRows(1);
      hoja.getRange('F1:G1').setValues([['Total de personas', '=SUM(D2:D)']]);
    }
    // El apóstrofo obliga a que sea texto: un nombre que empiece con = no se
    // ejecuta como fórmula.
    var fila = hoja.getRange('A:A').getValues().filter(function (v) { return v[0] !== ''; }).length + 1;
    hoja.getRange(fila, 1, 1, 4).setValues([[new Date(), "'" + String(d.nombre).slice(0, 100), d.asiste === true ? 'Sí' : 'No', Number(d.personas) || 0]]);
    return salida({ ok: true });
  } catch (err) {
    return salida({ ok: false, error: String(err) });
  } finally {
    candado.releaseLock();
  }
}

function salida(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
