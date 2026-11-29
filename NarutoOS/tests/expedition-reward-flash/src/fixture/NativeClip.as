package fixture
{
    import flash.display.Sprite;

    public dynamic class NativeClip extends Sprite
    {
        public var enabled:Boolean = true;
        public var label:String;

        public function NativeClip(name:String = "")
        {
            this.name = name;
        }
    }
}
