# Rótulo

PWA para ver os macros de alimentos pelo código de barras e somar o que você comeu no dia.

- Lê o código de barras pela câmera (EAN-13/EAN-8/UPC)
- Busca a tabela nutricional no [Open Food Facts](https://br.openfoodfacts.org)
- Se o produto não estiver na base: cadastro manual ou leitura da tabela por foto (OCR)
- Calcula os macros pela quantidade consumida e soma por refeição e por dia
- Metas diárias opcionais, histórico de produtos, backup em JSON
- Funciona offline (os dados ficam no aparelho)

App: https://peterson012.github.io/hello-world/

Arquivos estáticos, sem build. Para publicar, ative o GitHub Pages em Settings → Pages → branch `main`, pasta `/ (root)`.
