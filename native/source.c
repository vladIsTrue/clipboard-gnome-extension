#include <meta/meta-selection-source.h>

typedef struct {
    MetaSelectionSource parent;
    GVariant *files;
} ClipboardRibbonSource;

typedef struct {
    MetaSelectionSourceClass parent;
} ClipboardRibbonSourceClass;

G_DEFINE_TYPE(ClipboardRibbonSource, clipboard_ribbon_source, META_TYPE_SELECTION_SOURCE)

static GList *
ribbon_get_mimetypes(MetaSelectionSource *source)
{
    ClipboardRibbonSource *self = (ClipboardRibbonSource *) source;
    GVariantIter iter;
    const char *type;
    const char *path;
    GList *types = NULL;

    g_variant_iter_init(&iter, self->files);
    while (g_variant_iter_next(&iter, "{&s&s}", &type, &path))
        types = g_list_prepend(types, g_strdup(type));
    return g_list_reverse(types);
}

static void
on_file_opened(GObject *file, GAsyncResult *result, gpointer user_data)
{
    GTask *task = G_TASK(user_data);
    g_autoptr(GError) error = NULL;
    GFileInputStream *stream = g_file_read_finish(G_FILE(file), result, &error);

    if (stream)
        g_task_return_pointer(task, stream, g_object_unref);
    else
        g_task_return_error(task, g_steal_pointer(&error));
    g_object_unref(task);
}

static void
ribbon_read_async(MetaSelectionSource *source,
                  const char *mime_type,
                  GCancellable *cancellable,
                  GAsyncReadyCallback callback,
                  gpointer user_data)
{
    ClipboardRibbonSource *self = (ClipboardRibbonSource *) source;
    GTask *task = g_task_new(source, cancellable, callback, user_data);
    const char *path;

    if (!g_variant_lookup(self->files, mime_type, "&s", &path)) {
        g_task_return_new_error(task, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED,
                                "The clipboard format is unavailable");
        g_object_unref(task);
        return;
    }

    g_autoptr(GFile) file = g_file_new_for_path(path);
    g_file_read_async(file, G_PRIORITY_DEFAULT, cancellable, on_file_opened, task);
}

static GInputStream *
ribbon_read_finish(MetaSelectionSource *source, GAsyncResult *result, GError **error)
{
    g_return_val_if_fail(g_task_is_valid(result, source), NULL);
    return g_task_propagate_pointer(G_TASK(result), error);
}

static void
ribbon_finalize(GObject *object)
{
    ClipboardRibbonSource *self = (ClipboardRibbonSource *) object;

    g_clear_pointer(&self->files, g_variant_unref);
    G_OBJECT_CLASS(clipboard_ribbon_source_parent_class)->finalize(object);
}

static void
clipboard_ribbon_source_class_init(ClipboardRibbonSourceClass *klass)
{
    MetaSelectionSourceClass *source_class = META_SELECTION_SOURCE_CLASS(klass);
    source_class->get_mimetypes = ribbon_get_mimetypes;
    source_class->read_async = ribbon_read_async;
    source_class->read_finish = ribbon_read_finish;
    G_OBJECT_CLASS(klass)->finalize = ribbon_finalize;
}

static void
clipboard_ribbon_source_init(ClipboardRibbonSource *self)
{
    self->files = NULL;
}

GObject *
clipboard_ribbon_create_source(GVariant *files)
{
    g_return_val_if_fail(g_variant_is_of_type(files, G_VARIANT_TYPE("a{ss}")), NULL);

    ClipboardRibbonSource *source = g_object_new(clipboard_ribbon_source_get_type(), NULL);
    source->files = g_variant_ref(files);
    return G_OBJECT(source);
}
