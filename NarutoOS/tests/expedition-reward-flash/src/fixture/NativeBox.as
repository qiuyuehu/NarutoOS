package fixture
{
    import flash.display.Sprite;

    public class NativeBox extends Sprite
    {
        public var modal:Boolean = true;
        public var isShow:Boolean;
        public var isShowing:Boolean;
        public var content:NativeClip = new NativeClip();

        public function NativeBox(name:String)
        {
            this.name = name;
            addChild(content);
        }
    }
}
