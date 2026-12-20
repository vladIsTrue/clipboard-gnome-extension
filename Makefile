UUID := clipboard-ribbon@local
DEST := build/$(UUID)
ARCHIVE := $(UUID)-gnome46-$(shell uname -m).zip
INSTALL_DIR := $(if $(XDG_DATA_HOME),$(XDG_DATA_HOME),$(HOME)/.local/share)/gnome-shell/extensions/$(UUID)
MUTTER_API ?= 14
MUTTER_FLAGS = $(shell pkg-config --cflags --libs libmutter-$(MUTTER_API) gio-2.0)
GI_COMPILER ?= $(or $(shell command -v gi-compile-repository),g-ir-compiler)
EXTENSION_FILES := $(wildcard extension/*.js extension/*.css extension/*.json)
SCHEMA := extension/schemas/org.gnome.shell.extensions.clipboard-ribbon.gschema.xml

.PHONY: all install package
all: $(DEST)/native/libclipboard-ribbon.so $(DEST)/native/ClipboardRibbon-1.0.typelib $(DEST)/schemas/gschemas.compiled $(EXTENSION_FILES:extension/%=$(DEST)/%)

$(DEST)/native/libclipboard-ribbon.so: native/source.c
	mkdir -p "$(@D)"
	$(CC) $(CPPFLAGS) $(CFLAGS) -Wall -Wextra -fPIC -shared $(LDFLAGS) -Wl,-z,defs -o "$@" "$<" $(MUTTER_FLAGS)

$(DEST)/native/ClipboardRibbon-1.0.typelib: native/ClipboardRibbon-1.0.gir
	mkdir -p "$(@D)"
	$(GI_COMPILER) "$<" --output="$@"

$(DEST)/schemas/gschemas.compiled: $(SCHEMA)
	install -D -m 644 "$<" "$(@D)/$(notdir $(SCHEMA))"
	glib-compile-schemas --strict "$(@D)"

$(DEST)/%: extension/%
	install -D -m 644 "$<" "$@"

install: all
	mkdir -p "$(INSTALL_DIR)"
	cp -R "$(DEST)/." "$(INSTALL_DIR)/"

package: all
	cd "$(DEST)" && zip -q -r -FS "../$(ARCHIVE)" .
