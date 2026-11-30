# Tipografías

- `PlayfairDisplay-Regular.ttf`: Playfair Display, peso 400.
- `Lora-Regular.ttf`: Lora, peso 400.

Las dos son de Google Fonts (repositorio github.com/google/fonts, carpetas
`ofl/playfairdisplay` y `ofl/lora`), con licencia SIL Open Font License 1.1
(`OFL-PlayfairDisplay.txt`, `OFL-Lora.txt`). Se han generado como instancias
estáticas de peso 400 a partir de las fuentes variables con fontTools
(`fonttools varLib.instancer <fuente> wght=400`), porque el motor de dibujo
necesita TTF/OTF/WOFF de un solo peso.
