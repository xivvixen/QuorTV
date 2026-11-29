package android.app;

import android.content.Context;

/** Minimal Android Dialog stub for TVBox JAR spiders running in JVM. */
public class Dialog {
    private Context context;

    public interface OnCancelListener {
        void onCancel(Dialog dialog);
    }

    public interface OnDismissListener {
        void onDismiss(Dialog dialog);
    }

    public Dialog(Context context) {
        this.context = context;
    }

    public Dialog(Context context, int themeResId) {
        this.context = context;
    }

    public Context getContext() { return context; }
    public void setTitle(CharSequence title) {}
    public void setCancelable(boolean flag) {}
    public void setCanceledOnTouchOutside(boolean cancel) {}
    public void setOnCancelListener(OnCancelListener listener) {}
    public void setOnDismissListener(OnDismissListener listener) {}
    public void show() {}
    public void dismiss() {}
    public void cancel() {}
    public boolean isShowing() { return false; }
}
