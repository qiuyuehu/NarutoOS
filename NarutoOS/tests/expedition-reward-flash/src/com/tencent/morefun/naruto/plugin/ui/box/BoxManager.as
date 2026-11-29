package com.tencent.morefun.naruto.plugin.ui.box
{
    import flash.display.Sprite;
    import flash.events.EventDispatcher;
    import fixture.NativeBox;
    import fixture.NativeEvent;

    public final class BoxManager
    {
        public static const dispathcer:EventDispatcher = new EventDispatcher();
        public static const showingList:Array = [];
        public static var layer:Sprite;

        public static function show(box:NativeBox):void
        {
            layer.addChild(box);
            box.isShow = true;
            box.isShowing = true;
            dispathcer.dispatchEvent(new NativeEvent("boxShowed", box, null));
            showingList.push(box);
            dispathcer.dispatchEvent(new NativeEvent("boxShow", box, null));
        }

        public static function beginHide(box:NativeBox):void
        {
            box.isShow = false;
            box.isShowing = false;
            var index:int = showingList.indexOf(box);
            if (index >= 0) showingList.splice(index, 1);
            dispathcer.dispatchEvent(new NativeEvent("boxHide", box, null));
        }

        public static function detach(box:NativeBox, onDetached:Function = null):void
        {
            if (box.parent != null) box.parent.removeChild(box);
            if (onDetached != null) onDetached();
            dispathcer.dispatchEvent(new NativeEvent("boxHided", box, null));
        }
    }
}
