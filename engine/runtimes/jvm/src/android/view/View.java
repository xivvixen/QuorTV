package android.view;

import android.content.Context;

/** Minimal Android View stub for TVBox JAR spiders running in JVM. */
public class View {
    public static final int VISIBLE = 0x00000000;
    public static final int INVISIBLE = 0x00000004;
    public static final int GONE = 0x00000008;

    private Context context;
    private int visibility = VISIBLE;
    private Object tag;

    public interface OnClickListener {
        void onClick(View v);
    }

    public View() {}

    public View(Context context) {
        this.context = context;
    }

    public Context getContext() {
        return context;
    }

    public void setVisibility(int visibility) {
        this.visibility = visibility;
    }

    public int getVisibility() {
        return visibility;
    }

    public void setTag(Object tag) {
        this.tag = tag;
    }

    public Object getTag() {
        return tag;
    }

    public void setOnClickListener(OnClickListener l) {}

    public void setLayoutParams(ViewGroup.LayoutParams params) {}

    public View findViewById(int id) { return null; }

    public void setPadding(int left, int top, int right, int bottom) {}
}
